import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type { HomeEnvironment } from '@gyblos/config/home';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import type { BuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import type { createBuyerBatchSession } from '@gyblos/node/batch-buyer';
import { PaidUndeliveredError } from '@gyblos/node/buyer-paid-error';
import {
  UnsentSellerBusyError,
  type BuyerRoutePorts,
} from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import type { RpcFetch } from '@gyblos/node/request-timing';
import {
  BATCH_CHANNEL_STATUS,
  inspectBatchPool,
  poolFundingPending,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import * as observer from './channel-reconcile-observer';
import { idleFreeing, spareIdle } from './idle-sparing';
import { longRefusals } from './long-refusals';
import { pinnedFallback } from './pinned-policy';
import { handOff, refuseStopped, stopGuard } from './session-retirement-kinds';
import {
  fallbackCeilings,
  preferred,
  sellerRefusal,
  unlisted,
  withoutDeposit,
  withUsableChannel,
} from './usable-channel-choice';

export { paysFromOpenChannel } from './usable-channel-choice';

export class RetiredSellerChannel extends Error {
  constructor(readonly nodeId: string) {
    super('Retired seller channel');
  }
}
const retiredBy = (error: unknown, { nodeId }: { nodeId: string }) =>
  error instanceof RetiredSellerChannel && error.nodeId === nodeId;
export interface RetirementState {
  retirement?: { channels: Map<string, string>; discovered: Set<string> };
  undelivered?: Set<string>;
  overbilled?: Set<string>;
  sparing?: Set<Set<string>>;
}
function undeliveredOf(state: RetirementState) {
  return (state.undelivered ??= new Set());
}
export function stoppedSellers(state: RetirementState) {
  return [...undeliveredOf(state), ...(state.overbilled ?? [])];
}
function markUndelivered(state: RetirementState, nodeId: string) {
  const undelivered = undeliveredOf(state);
  if (undelivered.has(nodeId)) return;
  bounded(undelivered);
  undelivered.add(nodeId);
}
function markOverbilled(state: RetirementState, nodeId: string) {
  const overbilled = (state.overbilled ??= new Set());
  if (overbilled.has(nodeId)) return;
  bounded(overbilled);
  overbilled.add(nodeId);
}
export function overbilledPort(state: RetirementState) {
  return { onOverbilled: (nodeId: string) => markOverbilled(state, nodeId) };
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
  options: { observeChannel?: observer.ObserveChannel; rpcFetch?: RpcFetch },
  rpcUrl: string,
): observer.ObserveChannel {
  const read =
    options.observeChannel ??
    observer.observeChannelAt(rpcUrl, options.rpcFetch);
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
export function retiredSellers(state: RetirementState): ReadonlySet<string> {
  const retirement = retirementOf(state);
  return new Set([...retirement.channels.values(), ...retirement.discovered]);
}
export function retiredChannel(state: RetirementState, sellerNodeId: string) {
  return (channelId: string) =>
    retirementOf(state).channels.get(channelId) === sellerNodeId;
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
    freeIdle: idleFreeing(state),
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
function poolChannels(environment: HomeEnvironment = process.env) {
  return inspectBatchPool(batchPoolPathsIn(environment)).catch(() => []);
}
async function storedChannel(nodeId: string) {
  const stored = (await poolChannels()).find(
    (row) => row.terms.sellerNodeId === nodeId,
  )?.stored;
  return stored?.snapshot.channelId || undefined;
}
export async function journalExcluded(
  state: RetirementState,
  environment: HomeEnvironment = process.env,
) {
  const excluded = new Set<string>();
  for (const { stored } of await poolChannels(environment)) {
    const channelId = stored?.snapshot.channelId;
    for (const nodeId of stored?.retiredSellerNodeIds ?? [])
      if (
        nodeId !== stored?.terms.sellerNodeId ||
        (!!channelId && retirementOf(state).channels.has(channelId))
      )
        excluded.add(nodeId);
  }
  return excluded;
}
interface RetirementConfig {
  session?: object;
  routing?: BuyerRoutingPolicy;
  pinnedNodeId?: string;
  chosen?: boolean;
  doubtful?: () => Promise<string[]>;
  sawBusy?: (nodeId: string) => boolean;
}
export async function usableChannels(state: RetirementState) {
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
async function softlyAvoided(state: RetirementState, config: RetirementConfig) {
  const doubtful = (await config.doubtful?.()) ?? [];
  return [...retirementOf(state).channels.values(), ...doubtful];
}
async function deprioritized<T>(
  select: BuyerRoutePorts<T>['select'],
  softPin: boolean,
  hard: ReadonlySet<string>,
  soft: string[],
  ...[excluded, signal, policy]: Parameters<BuyerRoutePorts<T>['select']>
) {
  const pin = softPin ? undefined : policy.pinnedNodeId;
  const avoiding = (nodeId: string) => nodeId !== pin && !excluded.has(nodeId);
  const hardAvoid = [...hard].filter(avoiding);
  const softAvoid = soft.filter((id) => avoiding(id) && !hard.has(id));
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
function chooser<T>(
  pick: BuyerRoutePorts<T>['select'],
  state: RetirementState,
  config: RetirementConfig,
  omitted: () => Promise<Set<string>>,
): BuyerRoutePorts<T>['select'] {
  return async (...asked) =>
    deprioritized(
      pick,
      pinnedFallback(config),
      await omitted(),
      await softlyAvoided(state, config),
      ...asked,
    );
}
async function alternative<T>(
  select: BuyerRoutePorts<T>['select'],
  usable: () => Promise<string[]>,
  config: RetirementConfig,
  softPin: boolean,
  choice: {
    policy: Parameters<BuyerRoutePorts<T>['select']>[2];
    avoid: ReadonlySet<string>;
    winner: Parameters<BuyerRoutePorts<T>['paid']>[0];
    signal: AbortSignal;
    open: boolean;
  },
) {
  const { policy, winner, open } = choice;
  if (
    policy.pinnedNodeId === winner.nodeId &&
    !softPin &&
    !(open && policy.waitingFor === winner.nodeId)
  )
    return undefined;
  const priceCeilings = fallbackCeilings(config, winner, policy);
  if (!priceCeilings) return undefined;
  return (open ? withUsableChannel : preferred)(
    select,
    usable,
    choice.avoid,
    choice.signal,
    { ...policy, priceCeilings },
  );
}
type Winner = Parameters<BuyerRoutePorts<unknown>['paid']>[0];
function busySellers(
  usable: () => Promise<string[]>,
  { sawBusy }: RetirementConfig,
) {
  const busy = new Set<string>();
  return {
    note(error: unknown) {
      if (error instanceof UnsentSellerBusyError) busy.add(error.nodeId);
    },
    paysSoon: async (refusing: string) =>
      (await usable().catch(() => [])).some(
        (id) => id !== refusing && (busy.has(id) || sawBusy?.(id)),
      ),
  };
}
export function refusals(
  state: RetirementState,
  config: RetirementConfig,
  usable = () => usableChannels(state),
  excluded = () => journalExcluded(state),
) {
  const omitted = async () =>
    new Set([...(await excluded()), ...undeliveredOf(state)]);
  return {
    ...longRefusals(),
    route<T>(ports: BuyerRoutePorts<T>): BuyerRoutePorts<T> {
      const pick = stopGuard(state, ports.select, config);
      const tried = new Set<string>();
      const busy = busySellers(usable, config);
      let next: Awaited<ReturnType<typeof ports.select>> | undefined;
      let policy: Parameters<typeof ports.select>[2] | undefined;
      let refused = false;
      const choose = chooser(pick, state, config, omitted);
      const another = async (
        winner: Winner,
        signal: AbortSignal,
        open: boolean,
      ) =>
        policy && unlisted(winner)
          ? withoutDeposit(
              { select: choose, relist: ports.relist },
              config,
              tried,
              winner,
              signal,
              policy,
            )
          : policy &&
            alternative(pick, usable, config, pinnedFallback(config), {
              policy,
              avoid: new Set([...tried, ...(await omitted())]),
              winner,
              signal,
              open,
            });
      return spareIdle(state, config.chosen, usable, () => policy, {
        ...ports,
        takeRefusal() {
          if (!refused) return ports.takeRefusal?.() ?? false;
          refused = false;
          return true;
        },
        async select(skipped, signal, route) {
          policy = route;
          const winner =
            handOff(state, next) ?? (await choose(skipped, signal, route));
          next = undefined;
          tried.add(winner.nodeId);
          return winner;
        },
        async paid(winner, signal, ...rest) {
          refuseStopped(state, winner);
          try {
            return await ports.paid(winner, signal, ...rest);
          } catch (error) {
            busy.note(error);
            if (recordUndelivered(state, winner.nodeId, error)) throw error;
            const open = sellerRefusal(error, winner.nodeId);
            if (!open && !retiredBy(error, winner)) throw error;
            next = await another(winner, signal, open);
            if (!next && open) {
              if (!(await busy.paysSoon(winner.nodeId))) throw error;
              refused = true;
              return undefined;
            }
          }
          if (!next || next.nodeId === winner.nodeId) {
            const again = handOff(state, next) ?? winner;
            next = undefined;
            refuseStopped(state, again);
            return ports.paid(again, signal, ...rest);
          }
          refused = true;
          return undefined;
        },
      });
    },
  };
}
