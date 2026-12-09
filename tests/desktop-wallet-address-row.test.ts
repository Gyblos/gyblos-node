import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { COPY_FEEDBACK_MS, COPY_VARIANT } from '@gyblos/desktop/constants';

void test('the copy feedback lasts two seconds and the text variant is the one with visible feedback', () => {
  assert.equal(COPY_FEEDBACK_MS, 2000);
  assert.deepEqual(COPY_VARIANT, { ICON: 'icon', TEXT: 'text' });
});

void test('Billing overview lists the wallet address under the USDC wallet with a text copy action', async () => {
  const overview = await readFile(
    'apps/desktop/src/ui/PaymentMethods.tsx',
    'utf8',
  );
  assert.match(overview, /className="wallet-address-row"/);
  assert.match(overview, /<ValueField label="Wallet address"/);
  assert.match(overview, /label="Copy wallet address"/);
  assert.match(overview, /variant=\{COPY_VARIANT\.TEXT\}/);
  assert.match(overview, /useDesktopWallet\(\)\.address/);
});

void test('the text copy action shows a visible Copied or Could not copy status and clears it after the feedback time', async () => {
  const button = await readFile('apps/desktop/src/ui/CopyButton.tsx', 'utf8');
  assert.match(button, /COPY_FEEDBACK_MS/);
  assert.match(button, /<Tag tone=\{TONE\.SUCCESS\}>[\s\S]*Copied/);
  assert.match(button, /Could not copy/);
  assert.match(button, /role="status"/);
});

void test('the wallet address row aligns its value with the USDC wallet text column', async () => {
  const css = await readFile('apps/desktop/src/ui/desktop-design.css', 'utf8');
  assert.match(
    css,
    /\.desktop-frame \.wallet-address-row \{[^}]*grid-template-columns: auto minmax\(0, 1fr\);/,
  );
  assert.match(
    css,
    /\.desktop-frame \.wallet-address-row > \.ui-icon-tile \{[^}]*visibility: hidden;/,
  );
});
