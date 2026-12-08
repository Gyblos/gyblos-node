import assert from 'node:assert/strict';
import test from 'node:test';

import { runAdmin, type AdminIo } from '@gyblos/discovery-index/admin';

import {
  CLIENT_IP,
  expectError,
  INDEX_ORIGIN,
  indexNode,
} from './support/discovery-index-fixture';
import { enrollmentHarness } from './support/registration-fixture';

function admin(execute: (sql: string) => void) {
  let stdout = '';
  let stderr = '';
  const statements: string[] = [];
  const output: AdminIo = {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    execute: (sql) => {
      statements.push(sql);
      execute(sql);
    },
  };
  return {
    run: (argv: string[]) => runAdmin(argv, output),
    out: () => ({ stdout, stderr, statements }),
  };
}

void test('index:revoke stops publishing and index:restore readmits the seller', async (context) => {
  const harness = await enrollmentHarness('sqlite-d1');
  if (!harness) return context.skip('node:sqlite unavailable');
  const db = harness.db!;
  const seller = indexNode();
  assert.equal((await harness.register({ nodeId: seller.nodeId })).status, 201);
  const revoke = admin((sql) => db.raw.exec(sql));
  assert.equal(revoke.run(['revoke', seller.nodeId]), 0);
  assert.equal(revoke.out().statements.length, 1);
  await expectError(
    await harness.app.fetch(
      new Request(`${INDEX_ORIGIN}/v1/records`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': CLIENT_IP,
        },
        body: JSON.stringify({ record: await seller.catalog(1) }),
      }),
    ),
    403,
    'PUBLISH_NOT_ALLOWED',
  );
  const restore = admin((sql) => db.raw.exec(sql));
  assert.equal(restore.run(['restore', seller.nodeId]), 0);
  assert.equal(
    (
      await harness.app.fetch(
        new Request(`${INDEX_ORIGIN}/v1/records`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': CLIENT_IP,
          },
          body: JSON.stringify({ record: await seller.catalog(2) }),
        }),
      )
    ).status,
    201,
  );
});

void test('index:revoke and index:restore refuse bad input without touching D1', () => {
  for (const argv of [
    ['revoke'],
    ['revoke', 'AB'.repeat(32)],
    ['revoke', 'ab'.repeat(32), 'extra'],
    ['restore'],
    ['restore', 'xyz'],
    ['invite'],
    ['other'],
  ]) {
    const cli = admin(() => assert.fail('no SQL expected'));
    assert.equal(cli.run(argv), 1, argv.join(' '));
    assert.equal(cli.out().statements.length, 0);
    assert.notEqual(cli.out().stderr, '');
  }
});
