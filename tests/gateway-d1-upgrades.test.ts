import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';

function database(
  t: TestContext,
  app: 'gateway' | 'free-credits' | 'discovery-index',
) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const folder = new URL(`../apps/${app}/migrations/`, import.meta.url);
  const files = readdirSync(folder)
    .filter((file) => file.endsWith('.sql'))
    .sort();
  function through(name: string) {
    const last = files.indexOf(name);
    assert.ok(last >= 0, `Missing ${app} migration ${name}`);
    for (const file of files.splice(0, last + 1))
      db.exec(readFileSync(new URL(file, folder), 'utf8'));
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  }
  return { db, through };
}

void test('fresh analytics databases start without participants, traffic or balances', (t) => {
  const gateway = database(t, 'gateway');
  gateway.through('0009_gateway_analytics.sql');
  assert.deepEqual(
    gateway.db.prepare('SELECT * FROM product_members').all(),
    [],
  );
  assert.deepEqual(
    gateway.db.prepare('SELECT * FROM inference_timings').all(),
    [],
  );
  const credits = database(t, 'free-credits');
  credits.through('0004_credit_analytics.sql');
  assert.deepEqual(
    { ...credits.db.prepare('SELECT * FROM credit_usage_totals').get() },
    { budget: 0, remaining: 0, reserved: 0, consumed: 0 },
  );
});

void test('gateway upgrades keep existing key permissions, unresolved calls and historical usage', (t) => {
  const { db, through } = database(t, 'gateway');
  through('0000_gateway.sql');
  db.exec(`
    INSERT INTO user (id, name, email, email_verified, created_at, updated_at)
      VALUES ('u', 'fixture', 'fixture@example.invalid', 1, 1, 1);
    INSERT INTO apikey (id, config_id, reference_id, key, enabled, created_at, updated_at)
      VALUES ('k', 'config', 'u', 'digest', 1, 2, 2);
    INSERT INTO key_policy (id, daily, external, tail) VALUES ('k', 17, 1, 'tail');
    INSERT INTO requests (id, owner, key_id, provider, model, status, started, input, output)
      VALUES ('a', 'u', 'k', 'provider', 'one', 'ok', 3, 12, 4),
             ('b', 'u', 'k', 'provider', 'two', 'ok', 4, 20, 8);
  `);
  through('0004_gateway_cohorts.sql');
  db.exec(`
    INSERT INTO credit_ledger (operation, owner, kind, ref, amount, available, held, created)
      VALUES ('reserve', 'u', 'hold', 'record', 50, 100, 50, 5);
    INSERT INTO managed_calls (id, operation, owner, key_id, seller, alias, model, transport,
      input_rate, output_rate, max_input, max_output, ceiling, created, review)
      VALUES ('call', 'reserve', 'u', 'k', 'seller', 'alias', 'model', 'native',
              '1', '2', 10, 20, 50, 5, 0);
  `);
  through('0007_request_cached_input.sql');
  db.exec("UPDATE requests SET cached_input=0 WHERE id='b'");
  through('0008_gateway_byok_operation.sql');
  db.exec(`
    INSERT INTO promotion_members (github_id, created_at, buyer_node) VALUES ('member', 6, 'buyer');
    UPDATE requests SET byok_operation='same-operation' WHERE id='a';
  `);
  through('0009_gateway_analytics.sql');
  assert.equal(
    db
      .prepare('SELECT buyer_node FROM promotion_members WHERE github_id=?')
      .get('member')?.buyer_node,
    'buyer',
  );
  assert.deepEqual(db.prepare('SELECT * FROM product_members').all(), []);
  assert.deepEqual(db.prepare('SELECT * FROM inference_timings').all(), []);
  assert.deepEqual(
    {
      ...db
        .prepare(
          'SELECT daily, external, managed, revoked FROM key_policy WHERE id=?',
        )
        .get('k'),
    },
    { daily: 17, external: 1, managed: 0, revoked: null },
  );
  assert.deepEqual(
    {
      ...db
        .prepare(
          `SELECT available, held, ceiling, resolved, cached_input_rate, cached_input
      FROM managed_calls JOIN credit_ledger USING (owner, operation)`,
        )
        .get(),
    },
    {
      available: 100,
      held: 50,
      ceiling: 50,
      resolved: null,
      cached_input_rate: null,
      cached_input: null,
    },
  );
  assert.deepEqual(
    db
      .prepare(
        'SELECT id, input, output, cached_input, byok_operation, funding FROM requests ORDER BY id',
      )
      .all()
      .map((row) => ({ ...row })),
    [
      {
        id: 'a',
        input: 12,
        output: 4,
        cached_input: null,
        byok_operation: 'same-operation',
        funding: null,
      },
      {
        id: 'b',
        input: 20,
        output: 8,
        cached_input: 0,
        byok_operation: null,
        funding: null,
      },
    ],
  );
  assert.throws(
    () =>
      db.exec(
        "UPDATE requests SET byok_operation='same-operation' WHERE id='b'",
      ),
    /UNIQUE constraint failed: requests\.byok_operation/,
  );
});

void test('a credits upgrade keeps open v2 reservations distinct from free cache reads', (t) => {
  const { db, through } = database(t, 'free-credits');
  through('0002_welcome_expiry.sql');
  db.exec(`
    INSERT INTO credit_grants (id, buyer, budget_usd_micros, remaining_usd_micros, expires_at, created_at)
      VALUES ('g', 'buyer', 100, 55, 1000, 1);
    INSERT INTO credit_reservations (id, grant_id, seller, model_id, input_usd_micros_per_million,
      output_usd_micros_per_million, reserved_usd_micros, actual_usd_micros, state, created_at, updated_at)
      VALUES ('a', 'g', 'seller', 'model', 3, 6, 40, NULL, 'reserved', 2, 2),
             ('b', 'g', 'seller', 'model', 3, 6, 10, 5, 'reported', 3, 4);
  `);
  through('0003_cache_input_rate.sql');
  db.exec(`
    INSERT INTO credit_reservations (id, grant_id, seller, model_id, input_usd_micros_per_million,
      output_usd_micros_per_million, reserved_usd_micros, actual_usd_micros, state, created_at, updated_at,
      cached_input_usd_micros_per_million)
      VALUES ('c', 'g', 'seller', 'model', 3, 6, 10, 0, 'reported', 5, 6, 0);
  `);
  through('0004_credit_analytics.sql');
  assert.deepEqual(
    { ...db.prepare('SELECT * FROM credit_usage_totals').get() },
    { budget: 100, remaining: 55, reserved: 40, consumed: 5 },
  );
  assert.deepEqual(
    db
      .prepare(
        `SELECT state, remaining_usd_micros AS balance, reserved_usd_micros AS held,
        actual_usd_micros AS spent, cached_input_usd_micros_per_million AS cache
      FROM credit_reservations r JOIN credit_grants g ON r.grant_id=g.id ORDER BY r.id`,
      )
      .all()
      .map((row) => ({ ...row })),
    [
      { state: 'reserved', balance: 55, held: 40, spent: null, cache: null },
      { state: 'reported', balance: 55, held: 10, spent: 5, cache: null },
      { state: 'reported', balance: 55, held: 10, spent: 0, cache: 0 },
    ],
  );
  db.exec(`
    UPDATE credit_reservations SET actual_usd_micros=15, state='reported' WHERE id='a';
    UPDATE credit_grants SET remaining_usd_micros=80 WHERE id='g';
  `);
  assert.deepEqual(
    { ...db.prepare('SELECT * FROM credit_usage_totals').get() },
    { budget: 100, remaining: 80, reserved: 0, consumed: 20 },
  );
});

void test('a discovery upgrade preserves old catalogs without inventing a signed seller policy', (t) => {
  const { db, through } = database(t, 'discovery-index');
  through('0015_open-registrations.sql');
  db.exec(`INSERT INTO discovery_catalogs (node_id, owner, sequence, issued_at, expires_at, digest, signed_json)
    VALUES ('node', 'owner', 3, 1, 50, 'digest', 'original')`);
  through('0016_seller_policy.sql');
  assert.deepEqual(
    {
      ...db
        .prepare(
          'SELECT sequence, digest, signed_json, seller_policy FROM discovery_catalogs',
        )
        .get(),
    },
    {
      sequence: 3,
      digest: 'digest',
      signed_json: 'original',
      seller_policy: null,
    },
  );
});
