import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { NO_SPENDING_CAP_ATOMIC } from '@gyblos/config/batch-session';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { blockTestMeter, configureBlockEngine } from './batch-block-product';
import { multisellerLoopback } from './multiseller-session';

export async function closedChannelRig(
  t: TestContext,
  asked: number,
  blocks = false,
) {
  const f = await multisellerLoopback(
    null,
    undefined,
    undefined,
    undefined,
    undefined,
    blocks,
  );
  t.after(f.close);
  if (blocks) for (const offers of f.offers) configureBlockEngine(offers);
  const policy = {
    ...f.options.policy,
    renewalBudgetAtomic: NO_SPENDING_CAP_ATOMIC,
    whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  };
  const buyer = createBuyerSessionPool({
    ...f.options,
    policy,
    ...(blocks && { meter: blockTestMeter }),
  });
  t.after(buyer.close);
  const offer = f.offers[0]!;
  const ask = async (index: number) =>
    buyer.execute(
      await offer.quote(index),
      offer.input,
      t.signal,
      blocks ? async () => undefined : undefined,
    );
  for (let index = 1; index <= asked; index++) await ask(index);
  const row = async () => (await inspectBatchPool(f.paths))[0];
  const environment = { GYBLOS_HOME: join(f.a.root, 'multi') };
  const eligibility = (
    whenExhausted: (typeof CHANNEL_WHEN_EXHAUSTED)[keyof typeof CHANNEL_WHEN_EXHAUSTED],
    replacementAuthorized = false,
    renewalBudgetAtomic = NO_SPENDING_CAP_ATOMIC,
  ) => {
    const { terms } = f.a;
    return paidChannelEligibility(
      environment,
      {
        payer: terms.buyer,
        network: terms.network,
        mint: terms.mint,
        nodeId: terms.sellerNodeId,
        owner: terms.owner,
        maxAtomic: '100',
        replacementAuthorized,
        renewalPolicy: {
          depositAtomic: terms.depositAtomic,
          whenExhausted,
          ...(whenExhausted === CHANNEL_WHEN_EXHAUSTED.CONTINUE && {
            renewalBudgetAtomic,
          }),
        },
      },
      f.a.now,
      async () => SESSION_STATES.OPEN,
      t.signal,
    );
  };
  const eligible = async (...args: Parameters<typeof eligibility>) =>
    (await eligibility(...args)).blocker;
  return { f, buyer, ask, row, environment, eligibility, eligible };
}
