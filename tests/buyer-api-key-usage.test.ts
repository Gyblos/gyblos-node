import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { BUYER_KEY_CHARGE } from '@gyblos/protocol/buyer-api-keys';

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
const quote = (amount: string) => ({
  maxAtomic: amount,
  requestId: 'synthetic-request',
  requestDigest: 'a'.repeat(64),
  sellerNodeId: 'b'.repeat(64),
});
void test('a completed key request records the tokens it used across restart', async () => {
  const files = storage();
  const keys = await createBuyerApiKeys({ files, scope });
  const created = await keys.create('Coding tools', '100');
  const first = keys.operation(created.id);
  await first.reserve(quote('60'));
  await first.complete('30', BUYER_KEY_CHARGE.SETTLED, {
    inputTokens: 120,
    outputTokens: 30,
  });
  const second = keys.operation(created.id);
  await second.reserve(quote('10'));
  await second.complete('5', BUYER_KEY_CHARGE.APPROVED, {
    inputTokens: 8,
    outputTokens: 2,
  });
  const saved: unknown = JSON.parse(files.value() ?? '{}');
  const rows =
    saved && typeof saved === 'object' && 'keys' in saved
      ? (saved.keys as { tokensIn?: number; tokensOut?: number }[])
      : [];
  assert.deepEqual(
    rows.map((key) => [key.tokensIn, key.tokensOut]),
    [[128, 32]],
  );
  await keys.close();
  const restored = await createBuyerApiKeys({ files, scope });
  const key = (await restored.snapshot()).keys[0];
  assert.equal(key?.tokensIn, 128);
  assert.equal(key?.tokensOut, 32);
  assert.equal(key?.spentAtomic, '35');
  await restored.close();
});
void test('a saved ledger with impossible token counts never loads as a trusted key', async () => {
  const files = storage();
  const keys = await createBuyerApiKeys({ files, scope });
  const created = await keys.create('Coding tools', '100');
  const op = keys.operation(created.id);
  await op.reserve(quote('10'));
  await op.complete('5', BUYER_KEY_CHARGE.SETTLED, {
    inputTokens: 4,
    outputTokens: 2,
  });
  await keys.close();
  files.replace((files.value() ?? '').replace('"tokensIn":4', '"tokensIn":-4'));
  await assert.rejects(
    createBuyerApiKeys({ files, scope }),
    /BUYER_KEY_NEEDS_REVIEW/,
  );
});
void test('a retired key keeps its token totals in the aggregate row', async () => {
  const files = storage();
  const keys = await createBuyerApiKeys({ files, scope });
  const created = await keys.create('Old tool', '100');
  const op = keys.operation(created.id);
  await op.reserve(quote('20'));
  await op.complete('10', BUYER_KEY_CHARGE.SETTLED, {
    inputTokens: 40,
    outputTokens: 9,
  });
  await keys.revoke(created.id);
  const snapshot = await keys.snapshot();
  assert.deepEqual(snapshot.keys, []);
  assert.equal(snapshot.retired?.count, 1);
  assert.equal(snapshot.retired?.spentAtomic, '10');
  assert.equal(snapshot.retired?.tokensIn, 40);
  assert.equal(snapshot.retired?.tokensOut, 9);
  await keys.close();
});
void test('the paid session hands its answer usage to the key it charged', async () => {
  const source = await readFile(
    'packages/buyer/src/session-startup-ports.ts',
    'utf8',
  );
  assert.match(
    source,
    /recordApiKeyPayment\(\s*permission,\s*payment,\s*result\.value\.usage,?\s*\)/,
  );
});
