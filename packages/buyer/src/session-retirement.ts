import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type { HomeEnvironment } from '@gyblos/config/home';
import {
  batchPoolPathsIn,
  batchSessionPathsIn,
} from '@gyblos/config/home-payments';
import {
  fallbackPriceCeilings,
  parseBuyerRoutingPolicy,
  type BuyerRoutingPolicy,
} from '@gyblos/core/buyer-routing';
import type { createBuyerBatchSession } from '@gyblos/node/batch-buyer';
import { PaidUndeliveredError } from '@gyblos/node/buyer-paid-error';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import {
  BATCH_CHANNEL_STATUS,
  inspectBatchPool,
  inspectBatchSession,
  poolFundingPending,
} from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { observeChannelAt, type ObserveChannel } from './channel-eligibility';
import { longRefusals } from './long-refusals';
import { pinnedFallback } from './pinned-policy';

export class RetiredSellerChannel extends Error {
  constructor(readonly nodeId: string) {
    super('Retired seller channel');
  }
}
export interface RetirementState {
  retirement?: { channels: Map<string, string>; discovered: Set<string> };
  undelivered?: Set<string>;
}
function undeliveredOf(state: RetirementState) {
  return (state.undelivered ??= new Set());
}
function refuseUndelivered(state: RetirementState, nodeId: string) {
  if (undeliveredOf(state).has(nodeId))
    throw new UnsentSellerChoiceError(SESSION_CODES.UNAVAILABLE, nodeId);
}
function markUndelivered(state: RetirementState, nodeId: string) {
  const undelivered = undeliveredOf(state);
  if (undelivered.has(nodeId)) return;
  bounded(undelivered);
  undelivered.add(nodeId);
}
export function undeliveredPort(
  state: RetirementState,
): Required<
  Pick<
    NonNullable<Parameters<typeof createBuyerBatchSession>[0]>,
    'onUndelivered'
  >
> {
  return { onUndelivered: (nodeId: string) => markUndelivered(state, nodeId) };
}
function recordUndelivered(
  state: RetirementState,
  nodeId: string,
  error: unknown,
) {
  if (
    !(error instanceof PaidUndeliveredError) ||
    error.nodeId !== nodeId ||
    error.revealed
  )
    return false;
  markUndelivered(state, nodeId);
  return true;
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
export function closedWhenRetired(
  state: RetirementState,
  read: ObserveChannel,
  sellerNodeId: string,
): ObserveChannel {
  return (paths, terms, channelId, signal) =>
    retirementOf(state).channels.get(channelId) === sellerNodeId
      ? Promise.resolve(SESSION_STATES.CLOSED)
      : read(paths, terms, channelId, signal);
}
export function channels<
  Quote extends { offer: { nodeId: string } },
  Rest extends unknown[],
>(
  state: RetirementState,
  selected: (quote: Quote, ...rest: Rest) => Promise<unknown>,
  current = storedChannel,
) {
  return {
    async checkReusableChannel(quote: Quote, ...rest: Rest) {
      await selected(quote, ...rest);
      const { channels, discovered } = retirementOf(state);
      const channelId = await current(quote.offer.nodeId);
      if (
        discovered.delete(quote.offer.nodeId) ||
        (channelId !== undefined && channels.has(channelId))
      )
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
    let result: unknown;
    try {
      result = await selected(quote, ...rest);
    } catch (error) {
      if (discovered.delete(quote.offer.nodeId))
        throw new RetiredSellerChannel(quote.offer.nodeId);
      throw error;
    }
    if (discovered.delete(quote.offer.nodeId))
      throw new RetiredSellerChannel(quote.offer.nodeId);
    return result;
  };
}
function singleJournal(environment: HomeEnvironment = process.env) {
  return inspectBatchSession(
    batchSessionPathsIn(environment, P2P_ROLES.BUYER),
  ).catch(() => undefined);
}
async function storedChannel(nodeId: string) {
  const pool = await inspectBatchPool(batchPoolPathsIn(process.env), {
    includeLegacy: false,
  });
  const stored = pool.length
    ? pool.find((row) => row.terms.sellerNodeId === nodeId)?.stored
    : await singleJournal();
  return stored?.terms.sellerNodeId === nodeId && stored.snapshot.channelId
    ? stored.snapshot.channelId
    : undefined;
}
export async function journalExcluded(
  state: RetirementState,
  environment: HomeEnvironment = process.env,
) {
  const stored = await singleJournal(environment);
  const channelId = stored?.snapshot.channelId;
  return new Set(
    (stored?.retiredSellerNodeIds ?? []).filter(
      (nodeId) =>
        nodeId !== stored?.terms.sellerNodeId ||
        (!!channelId && retirementOf(state).channels.has(channelId)),
    ),
  );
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
  softPin: boolean,
  hard: ReadonlySet<string>,
  ...[excluded, signal, policy]: Parameters<BuyerRoutePorts<T>['select']>
) {
  const pin = softPin ? undefined : policy.pinnedNodeId;
  const avoiding = (nodeId: string) => nodeId !== pin && !excluded.has(nodeId);
  const hardAvoid = [...hard].filter(avoiding);
  const softAvoid = [...retirementOf(state).channels.values()].filter(
    (nodeId) => avoiding(nodeId) && !hard.has(nodeId),
  );
  const attempt = (avoid: string[]) =>
    select(
      new Set([...excluded, ...avoid]),
      signal,
      policy.pinnedNodeId && avoid.includes(policy.pinnedNodeId)
        ? { ...policy, pinnedNodeId: undefined }
        : policy,
    );
  if (softAvoid.length)
    try {
      return await attempt([...hardAvoid, ...softAvoid]);
    } catch {
      signal.throwIfAborted();
    }
  return attempt(hardAvoid);
}
function fallbackCeilings<T>(
  config: RetirementConfig,
  winner: Parameters<BuyerRoutePorts<T>['paid']>[0],
  policy: Parameters<BuyerRoutePorts<T>['select']>[2],
) {
  if (config.session?.totalDepositAtomic === undefined)
    return policy.priceCeilings;
  return fallbackPriceCeilings(
    parseBuyerRoutingPolicy(config.routing),
    winner.quote.offer.prices,
    policy.priceCeilings,
  );
}
export function refusals(
  state: RetirementState,
  config: RetirementConfig,
  usable = () => usableChannels(state),
  excluded = () => journalExcluded(state),
) {
  const omitted = async () =>
    new Set([...(await excluded()), ...undeliveredOf(state)]);
  const long = longRefusals();
  const softPin = pinnedFallback(config);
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
        const priceCeilings = fallbackCeilings(config, winner, policy);
        if (!priceCeilings) return undefined;
        const avoid = new Set([...tried, ...(await omitted())]);
        return preferred(ports.select, usable, avoid, signal, {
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
        async select(skipped, signal, route) {
          policy = route;
          const winner =
            next ??
            (await deprioritized(
              state,
              ports.select,
              softPin,
              await omitted(),
              skipped,
              signal,
              route,
            ));
          next = undefined;
          refuseUndelivered(state, winner.nodeId);
          tried.add(winner.nodeId);
          return winner;
        },
        async paid(winner, signal, sending, progress) {
          try {
            return await ports.paid(winner, signal, sending, progress);
          } catch (error) {
            if (recordUndelivered(state, winner.nodeId, error)) throw error;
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
