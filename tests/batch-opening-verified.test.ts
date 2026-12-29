import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { isBatchPayload, type BatchDepositPayload } from '@x402/svm';

import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

function depositOf(payload: string): BatchDepositPayload {
  const parsed: unknown = JSON.parse(payload);
  assert.ok(isBatchPayload(parsed) && parsed.type === 'deposit');
  return parsed;
}

async function verifiedRig(
  t: TestContext,
  verified: (opening: BatchDepositPayload) => BatchDepositPayload,
) {
  const rig = await sessionRig();
  t.after(rig.dispose);
  const inner = rig.sellerOptions.facilitator;
  const counted = { verified: 0 };
  rig.sellerOptions.facilitator = async (pending, channel) => {
    const facilitator = await inner(pending, channel);
    return {
      closeSettled: facilitator.closeSettled,
      verify: async (payment, requirements) => {
        if (payment.payload.type === 'deposit') counted.verified += 1;
        return facilitator.verify(payment, requirements);
      },
      settle: (payment, requirements) =>
        facilitator.settle(payment, requirements),
    };
  };
  const payload = await rig.buyer.open();
  rig.sellerOptions.verifiedOpening = verified(depositOf(payload));
  await rig.restart();
  return { rig, payload, counted };
}

void test('a seller stores the opening it already verified without verifying it again', async (t) => {
  const { rig, payload, counted } = await verifiedRig(t, (opening) => opening);
  await rig.seller().open(payload);
  assert.equal(counted.verified, 0);
  assert.deepEqual(rig.calls, ['deposit']);
});

void test('an opening different from the one the seller verified is verified before it is stored', async (t) => {
  const { rig, payload, counted } = await verifiedRig(t, (opening) => ({
    ...opening,
    voucher: { ...opening.voucher!, signature: 'different' },
  }));
  await rig.seller().open(payload);
  assert.equal(counted.verified, 1);
  assert.deepEqual(rig.calls, ['deposit']);
});

void test('the verified opening skips one verification only, even when the first open is refused before it is stored', async (t) => {
  const { rig, payload, counted } = await verifiedRig(t, (opening) => opening);
  await assert.rejects(rig.seller().open(`${payload} `.repeat(4096)), {
    code: SESSION_CODES.LIMIT,
  });
  await rig.seller().open(payload);
  assert.equal(counted.verified, 1);
  assert.deepEqual(rig.calls, ['deposit']);
});
