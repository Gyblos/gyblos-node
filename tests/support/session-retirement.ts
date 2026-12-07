import assert from 'node:assert/strict';

import * as retiring from '@gyblos/buyer/session-retirement';
import { batchSessionPathsIn } from '@gyblos/config';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';
import { BATCH_CHANNEL_STATUS } from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import type { PaymentSessionTerms } from '@gyblos/protocol/payment-session';

import { batchQuote } from './batch-quote';

export const SINGLE = {};
export const none = async () => new Set<string>();
export const POOL = {
  session: { totalDepositAtomic: '2' },
  routing: parseBuyerRoutingPolicy({ allowPinnedFallback: true }),
};
export const prices = {
  inputAtomicPerMtok: '1000000000000',
  outputAtomicPerMtok: '1000000000000',
};

export async function market(
  order: string[],
  options: {
    failures?: Set<string>;
    refused?: string[];
    configPin?: string;
    pricier?: string;
  } = {},
) {
  const { quote } = await batchQuote();
  const refused = new Set(options.refused ?? ['A']);
  const paid: string[] = [];
  const selections: (string | undefined)[] = [];
  const ports: BuyerRoutePorts<string> = {
    free: async () => assert.fail('free route'),
    async select(excluded, _signal, policy) {
      const pinned =
        'pinnedNodeId' in policy ? policy.pinnedNodeId : options.configPin;
      selections.push(pinned);
      const usable = (id: string) =>
        !excluded.has(id) &&
        !options.failures?.has(id) &&
        (id !== options.pricier ||
          BigInt(policy.priceCeilings.inputAtomicPerMtok) >
            BigInt(quote.offer.prices.inputAtomicPerMtok));
      const nodeId = pinned
        ? usable(pinned)
          ? pinned
          : undefined
        : order.find(usable);
      if (!nodeId) throw new Error('No seller');
      return { nodeId, quote };
    },
    async paid(winner) {
      paid.push(winner.nodeId);
      if (refused.delete(winner.nodeId))
        throw new retiring.RetiredSellerChannel(winner.nodeId);
      return winner.nodeId;
    },
  };
  return { ports, paid, selections };
}

export async function run(
  ports: BuyerRoutePorts<string>,
  pinnedNodeId?: string,
  excluded = new Set<string>(),
) {
  const signal = new AbortController().signal;
  while (true) {
    const winner = await ports.select(excluded, signal, {
      pinnedNodeId,
      priceCeilings: prices,
    });
    if (excluded.has(winner.nodeId)) return undefined;
    excluded.add(winner.nodeId);
    const result = await ports.paid(winner, signal);
    if (result !== undefined)
      return { result, refused: !!ports.takeRefusal?.() };
    assert.equal(ports.takeRefusal?.(), true);
  }
}

export function advancedTerms(sellerNodeId: string): PaymentSessionTerms {
  return {
    buyer: 'buyer',
    buyerNodeId: 'buyer node',
    owner: 'owner',
    sellerNodeId,
    network: 'network',
    mint: 'mint',
    payTo: 'pay to',
    feePayer: 'fee payer',
    authorizer: 'authorizer',
    treasury: 'treasury',
    protocolFeeBps: 0,
    withdrawDelaySeconds: 900,
    depositAtomic: '1',
    expiresAt: 1,
  };
}
export async function retire(
  state: retiring.RetirementState,
  sellerNodeId: string,
  channelId: string,
) {
  await retiring.observe(
    state,
    { observeChannel: async () => BATCH_CHANNEL_STATUS.ADVANCED },
    'http://127.0.0.1:9',
  )(
    batchSessionPathsIn({ GYBLOS_HOME: '/nonexistent' }, P2P_ROLES.BUYER),
    advancedTerms(sellerNodeId),
    channelId,
    new AbortController().signal,
  );
}
