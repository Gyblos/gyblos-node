import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const read = async (name: string) =>
  (await readFile('apps/desktop/src/ui/' + name, 'utf8')).replace(/\s+/g, ' ');

void test('every copy field shows whether the copy worked, from the result of the copy itself', async () => {
  const form = await read('Form.tsx');
  assert.match(form, /<CopyAction label=\{actionLabel\}/);
  assert.match(form, /onCopy: \(\) => Promise<boolean>/);
  for (const name of ['BuyerFunding.tsx', 'WalletOnboardingSteps.tsx'])
    assert.doesNotMatch(await read(name), /Address copied\./);
});

void test('the private key keeps hide and copy as icon buttons with accessible names', async () => {
  const key = await read('PrivateKey.tsx');
  assert.match(key, /<IconButton label="Hide private key"/);
  assert.match(key, /<CopyIcon label="Copy private key"/);
  assert.match(
    await read('CopyButton.tsx'),
    /<span className="sr-only" role="status">/,
  );
});

void test('payment history keeps one value per column and names no model under a status', async () => {
  const row = await read('SpendingPaymentRows.tsx');
  assert.doesNotMatch(row, /selectedModel|activity-row-meta/);
  assert.match(row, /<DataCell label="Method" wide>/);
});

void test('the details panel names the model with its mark and its seller', async () => {
  const details = await read('ConversationDetails.tsx');
  assert.match(details, /<AnswerModel model=\{last\.model\}/);
  assert.match(details, /label="Seller"/);
  assert.match(details, /label="Spend"/);
});
void test('the wallet ready screen reads the recovery file once, not on every render', async () => {
  const text = await readFile(
    new URL('../apps/desktop/src/ui/WalletBackup.tsx', import.meta.url),
    'utf8',
  );
  assert.match(text, /const refresh = useCallback\(/);
  assert.doesNotMatch(text, /refresh: \(\) =>/);
});
