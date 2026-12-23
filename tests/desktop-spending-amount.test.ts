import assert from 'node:assert/strict';
import test from 'node:test';

import { DEVNET_USDC } from '@gyblos/config/network';
import { x402Amount } from '@gyblos/desktop/x402-model';

const devnet = { mint: DEVNET_USDC };

void test('USDC amounts drop the zeros after the last digit that counts', () => {
  assert.equal(x402Amount('6000', devnet), '0.006');
  assert.equal(x402Amount('1', devnet), '0.000001');
  assert.equal(x402Amount('100000000', devnet), '100');
  assert.equal(x402Amount('0', devnet), '0');
});
