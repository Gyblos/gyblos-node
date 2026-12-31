import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

import { BATCH_SETTLEMENT_SCHEME, isBatchPayload } from '@x402/svm';
import { InMemoryBatchPendingSettlementStore } from '@x402/svm/batch-settlement/facilitator';

import { UPTO_CHANNEL_SETTINGS } from '@gyblos/config';
import { paymentSplits } from '@gyblos/protocol/payment-binding';
import type { SessionVoucher } from '@gyblos/protocol/payment-session';
import type {
  SessionBlockBuyer,
  SessionBlockIntent,
} from '@gyblos/protocol/session-blocks';

import type { validatorChannel } from './channel-validator';

export async function validatorDistribution(
  t: TestContext,
  f: Awaited<ReturnType<typeof validatorChannel>>,
  incremental: boolean,
) {
  const { terms, buyer } = f;
  const channelId = buyer.snapshot().channelId;
  const opening: unknown = JSON.parse(await buyer.open(undefined, true));
  assert.ok(isBatchPayload(opening));
  const { channelConfig } = opening;
  const scheme = await f.facilitator(
    new InMemoryBatchPendingSettlementStore(),
    { channelId, config: channelConfig },
  );
  const [namespace, reference] = terms.network.split(':');
  assert.ok(namespace && reference);
  const requirements = {
    scheme: BATCH_SETTLEMENT_SCHEME,
    network: `${namespace}:${reference}` as const,
    asset: terms.mint,
    amount: '0',
    payTo: terms.payTo,
    maxTimeoutSeconds: UPTO_CHANNEL_SETTINGS.maxTimeoutSeconds,
    extra: {
      feePayer: terms.feePayer,
      receiverAuthorizer: terms.authorizer,
      tokenProgram: UPTO_CHANNEL_SETTINGS.tokenProgram,
      withdrawDelay: terms.withdrawDelaySeconds,
      splits: paymentSplits(terms),
    },
  };

  const balances = async (amount: bigint) => {
    const bps = BigInt(terms.protocolFeeBps);
    const sellerBps = (100000000n + 9999n + bps) / (10000n + bps);
    const sellerUnits = (amount * sellerBps) / 10000n;
    const fee = (amount * (10000n - sellerBps)) / 10000n;
    assert.equal(await f.balance(terms.payTo), sellerUnits);
    assert.equal(await f.balance(terms.treasury), fee);
    assert.equal(sellerUnits + fee, amount);
    assert.equal((await f.state(channelId))?.settledAtomic, String(amount));
    t.diagnostic(
      'Paid ' + amount + ' seller ' + sellerUnits + ' treasury ' + fee,
    );
  };

  const distribute = async (voucher: SessionVoucher) => {
    assert.equal(voucher.channelId, channelId);
    if (incremental) {
      for (const payload of [
        { type: 'claim', claims: [{ channelId, channelConfig, voucher }] },
        { type: 'settle', channels: [{ channelId, channelConfig }] },
      ]) {
        const result = await scheme.settle(
          { x402Version: 2, accepted: requirements, payload },
          requirements,
        );
        assert.ok(result.success, 'Local ' + payload.type + ' failed');
      }
    }

    await balances(incremental ? BigInt(voucher.maxClaimableAmount) : 0n);
  };
  return { balances, distribute };
}

export function verifyStreamCharges(
  t: TestContext,
  buyer: SessionBlockBuyer,
  checkpoints: SessionBlockIntent[],
  unitPrice: bigint,
  requestCount: number,
) {
  const sequences = new Map<string, number>();
  let cumulative = 0n;
  const charges = new Map<string, bigint>();
  for (const { bill, index, usage } of checkpoints) {
    const id = bill.requestId;
    assert.equal(index, sequences.get(id) ?? 0);
    sequences.set(id, index + 1);
    const charge = BigInt(usage.inputTokens + usage.outputTokens) * unitPrice;
    assert.equal(BigInt(bill.chargedAtomic), charge);
    cumulative += charge - (charges.get(id) ?? 0n);
    charges.set(id, charge);
    assert.equal(BigInt(bill.cumulativeAtomic), cumulative);
  }
  assert.equal(charges.size, requestCount);
  assert.equal(cumulative, BigInt(buyer.snapshot().cumulativeAtomic));
  for (const [id, charge] of charges)
    assert.equal(buyer.acceptedBill?.(id)?.chargedAtomic, String(charge));
  t.diagnostic(
    'Accepted request:sequence@cumulative ' +
      checkpoints
        .map(
          ({ bill, index }) =>
            Number.parseInt(bill.requestId, 16) +
            ':' +
            index +
            '@' +
            bill.cumulativeAtomic,
        )
        .join(' '),
  );

  return cumulative;
}
