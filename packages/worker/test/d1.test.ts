import assert from 'node:assert/strict';
import test from 'node:test';

import { sql } from 'drizzle-orm';

import {
  createD1Orm,
  type D1Database,
  type D1PreparedStatement,
} from '@gyblos/worker/d1';

function fakeDatabase(): D1Database {
  const statement: D1PreparedStatement = {
    bind: () => statement,
    all: () => Promise.resolve({ results: [] }),
    run: () => Promise.resolve({ meta: { changes: 0 } }),
  };
  return {
    prepare: () => statement,
    batch: () => Promise.resolve([]),
  };
}

void test('a parameter the ORM cannot bind is refused with the owning app label in the message', async () => {
  const orm = createD1Orm(fakeDatabase(), {}, 'discovery');
  const failure = await orm
    .all(sql`select ${true} as value`)
    .catch((error: unknown) => error);
  assert.ok(failure instanceof Error);
  assert.ok(failure.cause instanceof TypeError);
  assert.equal(failure.cause.message, 'Unexpected discovery ORM parameter.');
});

void test('string, number and null parameters reach the database', async () => {
  const orm = createD1Orm(fakeDatabase(), {}, 'collector');
  assert.deepEqual(
    await orm.all(sql`select ${'a'} as text, ${1} as count, ${null} as none`),
    [],
  );
});
