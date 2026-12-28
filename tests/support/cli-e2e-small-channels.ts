import assert from 'node:assert/strict';

import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';

import { CLI_E2E } from './cli-e2e-constants';
import type { CliE2eHost } from './cli-e2e-host';

export const SMALL_DEPOSIT = 10_000n;
export const CHARGE = 728n;
export const CASE_MS = 2 * CLI_E2E.caseMs;
const SMALL = { deposit: SMALL_DEPOSIT, maxAtomic: 9000n };
export const RENEWAL_BUDGET = '100000';
export const ASK = { whenExhausted: CHANNEL_WHEN_EXHAUSTED.ASK } as const;

type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;
type Seller = Awaited<ReturnType<CliE2eHost['seller']>>;

export function smallChannels(
  mode: { renewalBudgetAtomic: string } | typeof ASK,
  channels = SMALL,
) {
  return (config: BuyerSelectionConfig) => {
    config.request.maxAtomic = String(channels.maxAtomic);
    config.request.priceCeilings = {
      inputAtomicPerMtok: '200000000',
      outputAtomicPerMtok: '400000000',
    };
    const { renewalBudgetAtomic, ...session } = config.session!;
    assert.ok(renewalBudgetAtomic);
    config.session = {
      ...session,
      depositAtomic: String(channels.deposit),
      ...mode,
    };
  };
}

export async function exhaust(buyer: Buyer, seller: Seller, channels = SMALL) {
  await buyer.start(['--seller', seller.role.nodeId]);
  let cumulative = 0n;
  while (channels.deposit - cumulative >= channels.maxAtomic) {
    const reply = await buyer.ask('synthetic question toward exhaustion');
    assert.equal(reply.execution, 'paid', JSON.stringify(reply));
    assert.equal(reply.payment?.approvedAtomic, String(CHARGE));
    cumulative += CHARGE;
    assert.equal(reply.payment?.cumulativeAtomic, String(cumulative));
  }
}

export async function channelOf(buyer: Buyer, seller: Seller) {
  const entry = (await buyer.pool()).find(
    (row) => row.terms.sellerNodeId === seller.role.nodeId,
  );
  assert.ok(entry?.stored?.snapshot);
  return entry.stored.snapshot;
}
