import assert from 'node:assert/strict';
import { test } from 'node:test';

import { managedGateway } from './support/gateway-managed';
import { connect } from './support/gateway-recheck';

const day = 86_400_000;
const today = () => Math.floor(Date.now() / day) * day;

void test('key counts require a committed policy and count an effective revocation once', async (t) => {
  const f = await managedGateway(t);
  const valid = await f.issue();
  const orphan = await f.issue();
  const db = f.db.raw;
  db.prepare('DELETE FROM key_policy WHERE id=?').run(orphan.id);
  const revoke = () =>
    f.request('/api/console/keys/revoke', { id: valid.id }, f.cookie);
  assert.equal((await revoke()).status, 200);
  assert.equal((await revoke()).status, 404);
  const counts = db.prepare('SELECT * FROM gateway_key_totals').get();
  assert.deepEqual(
    { ...counts },
    { issued: 1, owners: 1, revoked: 1, active: 0 },
  );
});

void test('hourly cleanup retains only anonymous daily cohorts of successful external calls', async (t) => {
  const f = await managedGateway(t);
  const db = f.db.raw;
  const stamp = today();
  db.prepare('UPDATE user SET created_at=?').run(stamp - 61 * day);
  const add = db.prepare(
    'INSERT INTO requests(id,owner,key_id,provider,model,status,code,started) SELECT ?,id,?,?,?,?,200,? FROM user LIMIT 1',
  );
  for (const [id, key, status, age] of [
    ['a', 'external', 'ok', 31],
    ['b', 'external', 'ok', 31],
    ['c', 'external', 'interrupted', 31],
    ['d', 'playground', 'ok', 31],
    ['e', 'external', 'cancelled', 30],
    ['f', 'external', 'ok', 29],
  ] as const)
    add.run(id, key, 'gyblos', 'model', status, stamp - age * day);
  const hourly = () => connect(f, () => null).run('17 * * * *');
  await hourly();
  await hourly();
  const rows = () =>
    db
      .prepare('SELECT * FROM gateway_cohorts ORDER BY activity_day')
      .all()
      .map((row) => ({ ...row }));
  assert.deepEqual(rows(), [
    {
      signup_day: stamp - 61 * day,
      activity_day: stamp - 31 * day,
      active_owners: 1,
      successful_requests: 2,
    },
    {
      signup_day: stamp - 61 * day,
      activity_day: stamp - 30 * day,
      active_owners: 0,
      successful_requests: 0,
    },
  ]);
  assert.deepEqual(
    db
      .prepare('SELECT id FROM requests')
      .all()
      .map((r) => r.id),
    ['f'],
  );
  db.prepare('UPDATE gateway_cohorts SET activity_day=activity_day-90*?').run(
    day,
  );
  await hourly();
  assert.deepEqual(rows(), []);
});
