import {
  fallbackPriceCeilings,
  parseBuyerRoutingPolicy,
  type BuyerRoutingPolicy,
} from '@gyblos/core/buyer-routing';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { UnsentOpeningError } from '@gyblos/node/batch-buyer';
import {
  InsufficientWalletBalanceError,
  UnsentBalanceFreeingError,
  UnsentSellerBusyError,
} from '@gyblos/node/buyer-paid-error';
import {
  exceedsCeilings,
  fallbackReference,
  type BuyerQuoteWinner,
} from '@gyblos/node/buyer-quote-execution';
import type {
  BuyerRoutePorts,
  QuestionBound,
} from '@gyblos/node/buyer-routing';
import {
  UnsentChannelRequestError,
  UnsentSellerChoiceError,
} from '@gyblos/node/buyer-session';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';
import {
  SESSION_CODES,
  UnsentChannelLimitError,
} from '@gyblos/protocol/payment-session';

import { FreeSelectionFailure } from './free-execution';
import { pinnedFallback, unpinned } from './pinned-policy';
import type { busySellers } from './turn-waiting';

export class FundedChannelShortfallError extends InsufficientWalletBalanceError {}
export class FreeSellerAwayError extends Error {
  constructor(
    readonly refusal: unknown,
    readonly until?: number,
  ) {
    super('Refused while a free seller is away', { cause: refusal });
  }
}

export function sellerRefusal(error: unknown, nodeId: string) {
  return (
    (error instanceof InsufficientWalletBalanceError &&
      !(error instanceof FundedChannelShortfallError)) ||
    ((error instanceof UnsentChannelLimitError ||
      (error instanceof UnsentSellerChoiceError &&
        error.code === SESSION_CODES.REPLACEMENT_REQUIRED)) &&
      error.nodeId === nodeId)
  );
}
const channelUnread = (error: unknown, nodeId: string) =>
  ((error instanceof UnsentChannelRequestError &&
    !(error.cause instanceof UnsentOpeningError)) ||
    (error instanceof UnsentSellerChoiceError &&
      error.code === SESSION_CODES.STATUS_UNKNOWN)) &&
  error.nodeId === nodeId;
const balanceFreeing = (error: unknown, nodeId: string) =>
  error instanceof UnsentBalanceFreeingError && error.nodeId === nodeId;
export const refusalOf = (error: unknown, nodeId: string) => {
  const freeing = balanceFreeing(error, nodeId);
  const open = sellerRefusal(error, nodeId);
  return {
    open,
    short: open && error instanceof InsufficientWalletBalanceError,
    unread: freeing || channelUnread(error, nodeId),
    freeing,
  };
};
export const FREE_ONLY: ReturnType<typeof refusalOf> = {
  open: false,
  short: false,
  unread: true,
  freeing: false,
};
export function picker<T>(
  select: BuyerRoutePorts<T>['select'],
  excluded: ReadonlySet<string>,
  signal: AbortSignal,
) {
  return (route: Parameters<BuyerRoutePorts<T>['select']>[2]) =>
    select(excluded, signal, route).catch(() => {
      signal.throwIfAborted();
      return undefined;
    });
}
type KeptWinner = Pick<BuyerQuoteWinner, 'nodeId' | 'raisedFrom'> & {
  unlisted?: true | undefined;
};
export const unlisted = (winner: KeptWinner) => winner.unlisted === true;
export function paysFromOpenChannel(
  winner: KeptWinner,
  requoted: boolean,
  model?: { replacementConfirmed?: boolean },
) {
  return (
    requoted ||
    winner.raisedFrom !== undefined ||
    (unlisted(winner) && !model?.replacementConfirmed)
  );
}
export type BusyTurn = (
  error: unknown,
  signal: AbortSignal,
  waiting: boolean,
) => Promise<boolean>;
export interface FallbackConfig {
  session?: object;
  routing?: BuyerRoutingPolicy;
  pinnedNodeId?: string;
  chosen?: boolean;
  busyTurn?: BusyTurn;
  markBusy?: (nodeId: string, unreached?: boolean) => void;
  openAtomic?: QuestionBound['openAtomic'];
}
type Route = Parameters<BuyerRoutePorts<unknown>['select']>[2];
function fallbackCeilings(
  config: FallbackConfig,
  winner: BuyerQuoteWinner,
  { priceCeilings }: Route,
) {
  if (config.session === undefined) return priceCeilings;
  const routing = parseBuyerRoutingPolicy(config.routing);
  return fallbackPriceCeilings(
    routing,
    fallbackReference(winner),
    priceCeilings,
  );
}
export async function withoutDeposit<T>(
  { select, relist }: Pick<BuyerRoutePorts<T>, 'select' | 'relist'>,
  config: FallbackConfig,
  tried: ReadonlySet<string>,
  winner: BuyerQuoteWinner,
  signal: AbortSignal,
  policy: Route,
) {
  const priceCeilings = fallbackCeilings(config, winner, policy);
  if (!priceCeilings) return undefined;
  const route = unpinned(config, winner.nodeId, policy);
  const within = { ...route, priceCeilings };
  const pinned = config.pinnedNodeId === winner.nodeId;
  const others = picker(select, tried, signal);
  try {
    return await select(tried, signal, within);
  } catch (error) {
    signal.throwIfAborted();
    if (!(await relist?.(error, signal)))
      return pinned ? undefined : others(route);
  }
  const listed = new Set([...tried].filter((id) => id !== winner.nodeId));
  const found = await picker(select, listed, signal)(within);
  if (found && !(found.nodeId === winner.nodeId && unlisted(found)))
    return found;
  return (await others(within)) ?? (pinned ? undefined : others(route));
}
async function withUsableChannel<T>(
  select: BuyerRoutePorts<T>['select'],
  usable: () => Promise<string[]>,
  ...[excluded, signal, policy]: Parameters<BuyerRoutePorts<T>['select']>
) {
  const pick = picker(select, excluded, signal);
  for (const nodeId of await usable().catch(() => [])) {
    if (excluded.has(nodeId)) continue;
    const found = await pick({ ...policy, pinnedNodeId: nodeId });
    if (found?.nodeId === nodeId) return found;
  }
  return undefined;
}
const price = ({ quote }: BuyerQuoteWinner) =>
  BigInt(quote.offer.prices.inputAtomicPerMtok) +
  BigInt(quote.offer.prices.outputAtomicPerMtok);
const cheaper = (
  current: BuyerQuoteWinner | undefined,
  found: BuyerQuoteWinner,
) => (current && price(current) <= price(found) ? current : found);
async function covers(
  { openAtomic }: FallbackConfig,
  { nodeId, quote }: BuyerQuoteWinner,
) {
  const left = await openAtomic?.(nodeId).catch(() => undefined);
  return left === undefined || BigInt(left) >= BigInt(quote.offer.maxAtomic);
}
export const askingOnly = (route: Route, nodeId: string) => ({
  ...route,
  pinnedNodeId: nodeId,
  waitingFor: nodeId,
});
async function cheapestChannel<T>(
  select: BuyerRoutePorts<T>['select'],
  holders: () => Promise<string[]>,
  config: FallbackConfig,
  ...[excluded, signal, route]: Parameters<BuyerRoutePorts<T>['select']>
) {
  const busy: UnsentSellerBusyError[] = [];
  const priceCeilings = route.maximumCeilings ?? route.priceCeilings;
  let within: BuyerQuoteWinner | undefined;
  let cheapest: BuyerQuoteWinner | undefined;
  for (const pinnedNodeId of await holders().catch(() => [])) {
    if (excluded.has(pinnedNodeId)) continue;
    const asked = { ...askingOnly(route, pinnedNodeId), priceCeilings };
    const found = await select(excluded, signal, asked).catch((error) => {
      signal.throwIfAborted();
      if (error instanceof UnsentSellerBusyError) busy.push(error);
      return undefined;
    });
    if (found?.nodeId !== pinnedNodeId) continue;
    const dearer = exceedsCeilings(found, route.priceCeilings);
    if (dearer && !(await covers(config, found))) continue;
    if (!dearer) within = cheaper(within, found);
    cheapest = cheaper(cheapest, found);
  }
  if (!cheapest)
    for (const { nodeId, unreached } of busy)
      config.markBusy?.(nodeId, unreached);
  return within ?? cheapest;
}
type Quotes = (nodeId: string) => Promise<boolean>;
type CheaperTurn = (nodeId: string, quotes: Quotes) => Promise<boolean>;
async function cheapestOpen<T>(
  select: BuyerRoutePorts<T>['select'],
  holders: () => Promise<string[]>,
  config: FallbackConfig,
  cheaperTurn: CheaperTurn,
  ...[excluded, signal, route]: Parameters<BuyerRoutePorts<T>['select']>
) {
  const held = await cheapestChannel(
    select,
    holders,
    config,
    excluded,
    signal,
    route,
  );
  if (!held || !exceedsCeilings(held, route.priceCeilings)) return held;
  const pick = picker(select, excluded, signal);
  const quotes = async (pinnedNodeId: string) =>
    (await pick(askingOnly(route, pinnedNodeId)))?.nodeId === pinnedNodeId;
  if (await cheaperTurn(held.nodeId, quotes)) return undefined;
  return { ...held, raisedFrom: route.priceCeilings };
}
const fixedSeller = ({ chosen, pinnedNodeId }: FallbackConfig) =>
  chosen === true || pinnedNodeId !== undefined;
const ANY_SELLER = '';
export function dearerAtItsTurn<T>(
  choose: BuyerRoutePorts<T>['select'],
  pick: BuyerRoutePorts<T>['select'],
  busy: ReturnType<typeof busySellers>,
  config: FallbackConfig,
  omitted: () => Promise<Set<string>>,
): BuyerRoutePorts<T>['select'] {
  return async (skipped, signal, route) => {
    try {
      return await choose(skipped, signal, route);
    } catch (error) {
      signal.throwIfAborted();
      if (fixedSeller(config)) throw error;
      const { short } = refusalOf(error, ANY_SELLER);
      if (short) busy.note(error, route);
      const refusing = short ? ANY_SELLER : busy.shortAt();
      if (refusing === undefined) throw error;
      const held = await cheapestOpen(
        pick,
        busy.held,
        config,
        (...asked) => busy.turnFirst(refusing, ...asked),
        new Set([...skipped, ...(await omitted())]),
        signal,
        route,
      );
      if (held) return { ...held, fundedInstead: true };
      if (short) await busy.cannotPay(refusing, error);
      throw short
        ? new FreeSelectionFailure({
            ok: false,
            code: SELLER_SELECTION_CODES.NO_CANDIDATES,
          })
        : error;
    }
  };
}
async function freeInstead<T>(
  select: BuyerRoutePorts<T>['select'],
  config: FallbackConfig,
  winner: BuyerQuoteWinner,
  ...[excluded, signal, policy]: Parameters<BuyerRoutePorts<T>['select']>
) {
  if (winner.quote.offer.reasoning === REASONING_LEVELS.OFF) return undefined;
  const { pinnedNodeId, ...route } = unpinned(config, winner.nodeId, policy);
  if (pinnedNodeId === winner.nodeId) return undefined;
  const free = {
    ...route,
    awaitClosed: true as const,
    pinnedNodeId:
      pinnedNodeId && excluded.has(pinnedNodeId) ? undefined : pinnedNodeId,
    priceCeilings: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
  };
  let waiting: boolean | undefined = false;
  for (;;)
    try {
      return await select(excluded, signal, free);
    } catch (error) {
      signal.throwIfAborted();
      waiting = await config.busyTurn?.(error, signal, waiting);
      if (!waiting) return undefined;
    }
}
async function preferred<T>(
  select: BuyerRoutePorts<T>['select'],
  usable: () => Promise<string[]>,
  ...[excluded, signal, policy]: Parameters<BuyerRoutePorts<T>['select']>
) {
  const found = await withUsableChannel(
    select,
    usable,
    excluded,
    signal,
    policy,
  );
  if (found) return found;
  return picker(
    select,
    excluded,
    signal,
  )(
    policy.pinnedNodeId && excluded.has(policy.pinnedNodeId)
      ? { ...policy, pinnedNodeId: undefined }
      : policy,
  );
}
export async function alternative<T>(
  select: BuyerRoutePorts<T>['select'],
  { usable, held: holders }: Record<'usable' | 'held', () => Promise<string[]>>,
  config: FallbackConfig,
  choice: {
    policy: Parameters<BuyerRoutePorts<T>['select']>[2];
    avoid: ReadonlySet<string>;
    winner: Parameters<BuyerRoutePorts<T>['paid']>[0];
    signal: AbortSignal;
    depositFirst: boolean;
    busyHolder: () => Promise<boolean>;
    shortWallet: boolean;
    cheaperTurn: CheaperTurn;
  } & ReturnType<typeof refusalOf>,
) {
  const { policy, winner, open, freeing } = choice;
  if (
    policy.pinnedNodeId === winner.nodeId &&
    (freeing || !pinnedFallback(config)) &&
    !(open && policy.waitingFor === winner.nodeId)
  )
    return undefined;
  const priceCeilings = fallbackCeilings(config, winner, policy);
  if (!priceCeilings) return undefined;
  const { avoid, signal } = choice;
  const route = { ...policy, priceCeilings };
  const { busyTurn, ...once } = config;
  const free = (asked: FallbackConfig) =>
    freeInstead(select, asked, winner, avoid, signal, route);
  if (choice.unread) return free(freeing ? once : config);
  if (!open) return preferred(select, usable, avoid, signal, route);
  const held =
    choice.shortWallet && !fixedSeller(config)
      ? await cheapestOpen(
          select,
          holders,
          config,
          choice.cheaperTurn,
          avoid,
          signal,
          route,
        )
      : await withUsableChannel(select, holders, avoid, signal, route);
  if (held || choice.depositFirst) return held;
  return free((await choice.busyHolder()) ? once : config);
}
