import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import {
  BUYER_API_KEYS,
  parseBuyerApiKeysSnapshot,
} from '@gyblos/protocol/buyer-api-keys';

const scope = {
  network: 'synthetic-network',
  mint: '1'.repeat(32),
  payer: '2'.repeat(32),
};
function storage() {
  let saved: string | undefined;
  return {
    read: async () => saved,
    write: async (text: string) => {
      saved = text;
    },
    value: () => saved,
    replace: (text: string) => {
      saved = text;
    },
  };
}
void test('a key keeps only the last four secret characters as its hint, and an older ledger without one still opens', async () => {
  const files = storage();
  const keys = await createBuyerApiKeys({ files, scope });
  const key = await keys.create('Coding tools', '100');
  const hint = key.secret.slice(-BUYER_API_KEYS.HINT_LENGTH);
  assert.equal((await keys.snapshot()).keys[0]?.hint, hint);
  assert.match(hint, BUYER_API_KEYS.HINT_PATTERN);
  const saved = files.value() ?? '';
  assert.ok(saved.includes(`"hint":"${hint}"`));
  assert.equal(
    saved.includes(key.secret.slice(0, -BUYER_API_KEYS.HINT_LENGTH)),
    false,
  );
  await keys.close();
  const older = JSON.parse(saved) as { keys: Array<{ hint?: string }> };
  delete older.keys[0]?.hint;
  files.replace(JSON.stringify(older));
  const restored = await createBuyerApiKeys({ files, scope });
  const listed = (await restored.snapshot()).keys[0];
  assert.equal(listed?.hint, undefined);
  assert.equal(restored.authenticate(key.secret), key.id);
  files.replace(saved.replace(`"hint":"${hint}"`, '"hint":"too-long"'));
  await assert.rejects(
    createBuyerApiKeys({ files, scope }),
    /BUYER_KEY_NEEDS_REVIEW/,
  );
  await restored.close();
});
void test('the key snapshot carries an optional four-character hint and refuses any other hint', () => {
  const key = {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Synthetic',
    limitAtomic: '100',
    spentAtomic: '0',
    settledAtomic: '0',
    approvedAtomic: '0',
    reservedAtomic: '0',
    revoked: false,
  };
  const snapshot = {
    version: BUYER_API_KEYS.VERSION,
    scope,
    keys: [{ ...key, hint: 'Ab9_' }],
    blocked: false,
  };
  assert.deepEqual(parseBuyerApiKeysSnapshot(snapshot), snapshot);
  assert.deepEqual(
    parseBuyerApiKeysSnapshot({ ...snapshot, keys: [key] }).keys,
    [key],
  );
  for (const hint of ['abc', 'abcde', 'ab/c', ''])
    assert.throws(
      () =>
        parseBuyerApiKeysSnapshot({
          ...snapshot,
          keys: [{ ...key, hint }],
        }),
      /BUYER_KEY_INVALID/,
    );
});
void test('the hint pattern accepts exactly the hint length', () => {
  const exact = 'a'.repeat(BUYER_API_KEYS.HINT_LENGTH);
  assert.match(exact, BUYER_API_KEYS.HINT_PATTERN);
  assert.doesNotMatch(`${exact}a`, BUYER_API_KEYS.HINT_PATTERN);
  assert.doesNotMatch(exact.slice(1), BUYER_API_KEYS.HINT_PATTERN);
});
