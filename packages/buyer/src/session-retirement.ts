import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type { HomeEnvironment } from '@gyblos/config/home';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import type { BuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import type { createBuyerBatchSession } from '@gyblos/node/batch-buyer';
import { PaidUndeliveredError } from '@gyblos/node/buyer-paid-error';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import type { OverbilledKind } from '@gyblos/node/constants';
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
import {
  idleSellersFor,
  otherSeller,
  spareIdle,
  type Sparing,
} from './idle-sparing';
import { longRefusals, type MissedSeller } from './long-refusals';
import {
  noteOverbilled,
  overbilledStops,
  type OverbilledSellers,
} from './overbilled-sellers';
import { pinnedFallback } from './pinned-policy';
import { handOff, refuseStopped, stopGuard } from './session-retirement-kinds';
import { busySellers, type PayingSellers } from './turn-waiting';
import {
  cheapestOpen,
  fixedSeller,
  FREE_ONLY,
  refusalOf,
  type BusyTurn,
} from './usable-channel-choice';

export { paysFromOpenChannel } from './usable-channel-choice';

export class RetiredSellerChannel extends Error {
  constructor(readonly nodeId: string) {
    super('Retired seller channel');
  }
}
const retiredBy = (error: unknown, { nodeId }: { nodeId: string }) =>
  error instanceof RetiredSellerChannel && error.nodeId === nodeId;
export interface RetirementState extends Sparing, PayingSellers {
  retirement?: { channels: Map<string, string>; discovered: Set<string> };
  undelivered?: Set<string>;
  overbilled?: OverbilledSellers;
}
function undeliveredOf(state: RetirementState) {
  return (state.undelivered ??= new Set());
}
export function stoppedSellers(state: RetirementState) {
  return [...undeliveredOf(state), ...overbilledStops(state.overbilled)];
}
function markUndelivered(state: RetirementState, nodeId: string) {
  const undelivered = undeliveredOf(state);
  if (undelivered.has(nodeId)) return;
  bounded(undelivered);
  undelivered.add(nodeId);
}
export function overbilledPort(state: RetirementState) {
  return {
    onOverbilled: (nodeId: string, kind: OverbilledKind) =>
      noteOverbilled((state.overbilled ??= new Map()), nodeId, kind),
  };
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
    idleSellers: idleSellersFor(state, () => stoppedSellers(state)),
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
  isBusy?: (nodeId: string) => boolean;
  busyTurn?: BusyTurn;
  missedFree?: () => MissedSeller | undefined;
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
function dearerAtItsTurn<T>(
  choose: BuyerRoutePorts<T>['select'],
  pick: BuyerRoutePorts<T>['select'],
  busy: ReturnType<typeof busySellers>,
  config: RetirementConfig,
  omitted: () => Promise<Set<string>>,
): BuyerRoutePorts<T>['select'] {
  return async (skipped, signal, route) => {
    try {
      return await choose(skipped, signal, route);
    } catch (error) {
      signal.throwIfAborted();
      const refusing = busy.shortAt();
      if (refusing === undefined || fixedSeller(config)) throw error;
      const held = await cheapestOpen(
        pick,
        busy.held,
        (...asked) => busy.turnFirst(refusing, ...asked),
        new Set([...skipped, ...(await omitted())]),
        signal,
        route,
      );
      if (!held) throw error;
      return held;
    }
  };
}
const omittedSellers = async (
  state: RetirementState,
  excluded: () => Promise<Set<string>>,
) => new Set([...(await excluded()), ...undeliveredOf(state)]);
type Winner = Parameters<BuyerRoutePorts<unknown>['paid']>[0];
export function refusals(
  state: RetirementState,
  config: RetirementConfig,
  usable = () => usableChannels(state),
  excluded = () => journalExcluded(state),
) {
  const omitted = () => omittedSellers(state, excluded);
  const busy = busySellers(usable, config, state);
  return {
    ...longRefusals(config),
    relisting: busy.relisting,
    route<T>(ports: BuyerRoutePorts<T>): BuyerRoutePorts<T> {
      const pick = stopGuard(state, ports.select, config);
      const tried = new Set<string>();
      let next: Awaited<ReturnType<typeof ports.select>> | undefined;
      let policy: Parameters<typeof ports.select>[2] | undefined;
      let refused = false;
      const choose = chooser(pick, state, config, omitted);
      const atTurn = dearerAtItsTurn(choose, pick, busy, config, omitted);
      const another = otherSeller(state, config, () => policy, {
        ports: { select: choose, relist: ports.relist },
        pick,
        busy,
        omitted,
        tried,
      });
      const holders = {
        ...busy,
        stopped: () => stoppedSellers(state),
        requote: choose,
        async instead(...asked: [Winner, AbortSignal]) {
          next = await another(...asked, FREE_ONLY);
          return (refused = next !== undefined);
        },
      };
      return spareIdle(state, config, holders, () => policy, {
        ...ports,
        waitsForDeposit: busy.short,
        takeRefusal() {
          if (!refused) return ports.takeRefusal?.() ?? false;
          refused = false;
          return true;
        },
        async select(skipped, signal, route) {
          policy = route;
          const winner =
            handOff(state, next) ?? (await atTurn(skipped, signal, route));
          next = undefined;
          tried.add(winner.nodeId);
          return winner;
        },
        async paid(winner, signal, ...rest) {
          busy.settle();
          refuseStopped(state, winner);
          try {
            return await ports.paid(winner, signal, ...rest);
          } catch (error) {
            busy.note(error, policy, tried);
            if (recordUndelivered(state, winner.nodeId, error)) throw error;
            const refusal = refusalOf(error, winner.nodeId);
            const { open, unread } = refusal;
            if (!open && !unread && !retiredBy(error, winner)) throw error;
            next = await another(winner, signal, refusal);
            if (!next && unread) throw error;
            if (!next && open) await busy.cannotPay(winner.nodeId, error);
          }
          if (!busy.short() && (!next || next.nodeId === winner.nodeId)) {
            const again = handOff(state, next) ?? winner;
            next = undefined;
            refuseStopped(state, again);
            return ports.paid(again, signal, ...rest);
          }
          refused = busy.keepsPrice();
          return undefined;
        },
      });
    },
  };
}
