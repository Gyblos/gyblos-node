import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import {
  fallbackPriceCeilings,
  parseBuyerRoutingPolicy,
  type BuyerRoutingPolicy,
} from '@gyblos/core/buyer-routing';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import {
  BATCH_CHANNEL_STATUS,
  inspectBatchPool,
  poolFundingPending,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { observeChannelAt, type ObserveChannel } from './channel-eligibility';
import { longRefusals } from './long-refusals';

export class RetiredSellerChannel extends Error {
  constructor(readonly nodeId: string) {
    super('Retired seller channel');
  }
}
export interface RetirementState {
  retirement?: { channels: Map<string, string>; discovered: Set<string> };
}
function retirementOf(state: RetirementState) {
  return (state.retirement ??= { channels: new Map(), discovered: new Set() });
}
function bounded<T>(values: Set<T> | Map<T, unknown>) {
  if (values.size < BATCH_SESSION_DEFAULTS.maxSessions) return;
  const oldest = values.keys().next();
  if (!oldest.done) values.delete(oldest.value);
}
export function observe(
  state: RetirementState,
  options: { observeChannel?: ObserveChannel },
  rpcUrl: string,
): ObserveChannel {
  const read = options.observeChannel ?? observeChannelAt(rpcUrl);
  return async (paths, terms, channelId, signal) => {
    const retirement = retirementOf(state);
    if (retirement.channels.has(channelId))
      return BATCH_CHANNEL_STATUS.ADVANCED;
    const status = await read(paths, terms, channelId, signal);
    if (status === BATCH_CHANNEL_STATUS.ADVANCED) {
      bounded(retirement.channels);
      bounded(retirement.discovered);
      retirement.channels.set(channelId, terms.sellerNodeId);
      retirement.discovered.add(terms.sellerNodeId);
    }
    return status;
  };
}
export function channels<
  Quote extends { offer: { nodeId: string } },
  Rest extends unknown[],
>(
  state: RetirementState,
  selected: (quote: Quote, ...rest: Rest) => Promise<unknown>,
) {
  return {
    async checkReusableChannel(quote: Quote, ...rest: Rest) {
      await selected(quote, ...rest);
      if (retirementOf(state).discovered.delete(quote.offer.nodeId))
        throw new UnsentSellerChoiceError(
          SESSION_CODES.STATUS_UNKNOWN,
          quote.offer.nodeId,
        );
    },
    retired: (channelId: string) => retirementOf(state).channels.has(channelId),
  };
}
export function check<
  Quote extends { offer: { nodeId: string } },
  Rest extends unknown[],
>(
  state: RetirementState,
  selected: (quote: Quote, ...rest: Rest) => Promise<unknown>,
) {
  return async (quote: Quote, ...rest: Rest) => {
    const { discovered } = retirementOf(state);
    discovered.delete(quote.offer.nodeId);
    try {
      await selected(quote, ...rest);
    } catch (error) {
      if (discovered.delete(quote.offer.nodeId))
        throw new RetiredSellerChannel(quote.offer.nodeId);
      throw error;
    }
    if (discovered.delete(quote.offer.nodeId))
      throw new RetiredSellerChannel(quote.offer.nodeId);
  };
}
interface RetirementConfig {
  session?: { totalDepositAtomic?: string };
  routing?: BuyerRoutingPolicy;
}
async function usableChannels(state: RetirementState) {
  const { channels } = retirementOf(state);
  const entries = await inspectBatchPool(batchPoolPathsIn(process.env), {
    includeLegacy: false,
  });
  return entries.flatMap((row) =>
    row.stored?.snapshot.state === SESSION_STATES.OPEN &&
    row.stored.snapshot.channelId &&
    !row.stored.openingPending &&
    !poolFundingPending(row) &&
    !channels.has(row.stored.snapshot.channelId) &&
    Date.now() < row.terms.expiresAt
      ? [row.terms.sellerNodeId]
      : [],
  );
}
async function preferred<T>(
  select: BuyerRoutePorts<T>['select'],
  usable: () => Promise<string[]>,
  ...[excluded, signal, policy]: Parameters<BuyerRoutePorts<T>['select']>
) {
  const pick = (route: typeof policy) =>
    select(excluded, signal, route).catch(() => {
      signal.throwIfAborted();
      return undefined;
    });
  for (const nodeId of await usable().catch(() => [])) {
    if (excluded.has(nodeId)) continue;
    const found = await pick({ ...policy, pinnedNodeId: nodeId });
    if (found?.nodeId === nodeId) return found;
  }
  return pick(
    policy.pinnedNodeId && excluded.has(policy.pinnedNodeId)
      ? { ...policy, pinnedNodeId: undefined }
      : policy,
  );
}
async function deprioritized<T>(
  state: RetirementState,
  select: BuyerRoutePorts<T>['select'],
  usable: () => Promise<string[]>,
  softPin: boolean,
  ...[excluded, signal, policy]: Parameters<BuyerRoutePorts<T>['select']>
) {
  const avoid = [...retirementOf(state).channels.values()].filter(
    (nodeId) =>
      !excluded.has(nodeId) && (softPin || nodeId !== policy.pinnedNodeId),
  );
  const found = avoid.length
    ? await preferred(
        select,
        usable,
        new Set([...excluded, ...avoid]),
        signal,
        policy,
      )
    : undefined;
  return found ?? select(excluded, signal, policy);
}
export function refusals(
  state: RetirementState,
  config: RetirementConfig,
  usable = () => usableChannels(state),
) {
  const long = longRefusals();
  const softPin =
    config.session?.totalDepositAtomic !== undefined &&
    config.routing?.allowPinnedFallback === true;
  return {
    ...long,
    route<T>(ports: BuyerRoutePorts<T>): BuyerRoutePorts<T> {
      const tried = new Set<string>();
      let next: Awaited<ReturnType<typeof ports.select>> | undefined;
      let policy: Parameters<typeof ports.select>[2] | undefined;
      let refused = false;
      const another = async (
        winner: Parameters<typeof ports.paid>[0],
        signal: AbortSignal,
      ) => {
        if (!policy || (policy.pinnedNodeId === winner.nodeId && !softPin))
          return undefined;
        const priceCeilings =
          config.session?.totalDepositAtomic === undefined
            ? policy.priceCeilings
            : fallbackPriceCeilings(
                parseBuyerRoutingPolicy(config.routing),
                winner.quote.offer.prices,
                policy.priceCeilings,
              );
        if (!priceCeilings) return undefined;
        return preferred(ports.select, usable, new Set(tried), signal, {
          ...policy,
          priceCeilings,
        });
      };
      return {
        ...ports,
        takeRefusal() {
          if (!refused) return ports.takeRefusal?.() ?? false;
          refused = false;
          return true;
        },
        async select(excluded, signal, route) {
          policy = route;
          const winner =
            next ??
            (await deprioritized(
              state,
              ports.select,
              usable,
              softPin,
              excluded,
              signal,
              route,
            ));
          next = undefined;
          tried.add(winner.nodeId);
          return winner;
        },
        async paid(winner, signal, sending, progress) {
          try {
            return await ports.paid(winner, signal, sending, progress);
          } catch (error) {
            if (
              !(error instanceof RetiredSellerChannel) ||
              error.nodeId !== winner.nodeId
            )
              throw error;
          }
          next = await another(winner, signal);
          if (!next) return ports.paid(winner, signal, sending, progress);
          refused = true;
          return undefined;
        },
      };
    },
  };
}
