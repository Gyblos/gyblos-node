import assert from 'node:assert/strict';
import test from 'node:test';

import { DEVNET_USDC } from '@gyblos/config/network';
import { x402Amount } from '@gyblos/desktop/x402-model';

const devnet = { mint: DEVNET_USDC };

void test('USDC amounts keep six decimals', () => {
  assert.equal(x402Amount('6000', devnet), '0.006000');
});
