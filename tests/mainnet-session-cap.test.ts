import assert from 'node:assert/strict';
import test from 'node:test';

import { generateKeyPairSigner } from '@solana/kit';
import { SOLANA_MAINNET_CAIP2, USDC_MAINNET_ADDRESS } from '@x402/svm';

import { MAINNET_PILOT_MAX_USDC_ATOMIC } from '@gyblos/core/constants';
import {
  createBatchBuyer,
  createBatchSeller,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

const OVER_CAP = String(BigInt(MAINNET_PILOT_MAX_USDC_ATOMIC) + 1n);

void test('a mainnet USDC session opens, charges and closes at the 1 USDC pilot cap', async (t) => {
  const rig = await sessionRig({
    network: SOLANA_MAINNET_CAIP2,
    mint: USDC_MAINNET_ADDRESS,
    depositAtomic: MAINNET_PILOT_MAX_USDC_ATOMIC,
  });
  t.after(rig.dispose);
  await rig.open();
  await rig.serve(1, '40');
  const settlement = await rig.seller().close();
  assert.equal(settlement.chargedAtomic, '40');
  assert.equal(
    settlement.refundedAtomic,
    String(BigInt(MAINNET_PILOT_MAX_USDC_ATOMIC) - 40n),
  );
});

void test('buyer and seller each refuse mainnet terms above the pilot cap or in another token', async (t) => {
  const rig = await sessionRig({
    network: SOLANA_MAINNET_CAIP2,
    mint: USDC_MAINNET_ADDRESS,
    depositAtomic: MAINNET_PILOT_MAX_USDC_ATOMIC,
  });
  t.after(rig.dispose);
  const otherToken = (await generateKeyPairSigner()).address;
  for (const [terms, code] of [
    [{ ...rig.terms, depositAtomic: OVER_CAP }, SESSION_CODES.LIMIT],
    [{ ...rig.terms, mint: otherToken }, SESSION_CODES.BINDING],
  ] as const) {
    await assert.rejects(createBatchBuyer({ ...rig.buyerOptions, terms }), {
      code,
    });
    await assert.rejects(createBatchSeller({ ...rig.sellerOptions, terms }), {
      code,
    });
  }
});
