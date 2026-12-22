import assert from 'node:assert/strict';
import test from 'node:test';

import { figureText } from '@gyblos/explorer/board-figure-text';
import { usdPerMtok } from '@gyblos/explorer/figures';
import { usdc } from '@gyblos/explorer/format';

const pricePerMtok = (atomic: string) =>
  figureText(usdPerMtok(atomic), 'price');

void test('money on Solana is always dollars with six decimals', () => {
  assert.equal(usdc(3_210n), '$0.003210');
  assert.equal(usdc(0n), '$0.000000');
  assert.equal(usdc(12_345_678_901n), '$12,345.678901');
  assert.equal(usdc(-70n), '-$0.000070');
});

void test('a price per million tokens has at least four decimals and never loses one', () => {
  assert.equal(pricePerMtok('1508000'), '$1.5080');
  assert.equal(pricePerMtok('18720000'), '$18.7200');
  assert.equal(pricePerMtok('374400'), '$0.3744');
  assert.equal(pricePerMtok('83205'), '$0.083205');
  assert.equal(pricePerMtok('1234567890'), '$1,234.56789');
  assert.equal(pricePerMtok('0'), 'Free');
});

void test('a chart figure reads like the same figure in a table', () => {
  assert.equal(figureText('0.00321', 'usdc'), '$0.003210');
  assert.equal(figureText('12345678.901234', 'usdc'), '$12,345,678.901234');
  assert.equal(figureText('1.508', 'price'), '$1.5080');
  assert.equal(figureText('0', 'price'), 'Free');
  assert.equal(figureText(3.099, 'average'), '3.1');
  assert.equal(figureText(3, 'average'), '3');
  assert.equal(figureText(1234, 'count'), '1,234');
  assert.equal(figureText(null, 'usdc'), 'No observation');
});
