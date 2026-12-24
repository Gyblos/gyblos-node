import {
  fallbackPriceCeilings,
  parseBuyerRoutingPolicy,
  type BuyerRoutingPolicy,
} from '@gyblos/core/buyer-routing';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import {
  fallbackReference,
  type BuyerQuoteWinner,
} from '@gyblos/node/buyer-quote-execution';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';
import {
  SESSION_CODES,
  UnsentChannelLimitError,
} from '@gyblos/protocol/payment-session';

import { unpinned } from './pinned-policy';

export class FundedChannelShortfallError extends InsufficientWalletBalanceError {}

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
type KeptWinner = { nodeId: string; unlisted?: true | undefined };
export const unlisted = (winner: KeptWinner) => winner.unlisted === true;
export function paysFromOpenChannel(
  winner: KeptWinner,
  requoted: boolean,
  model?: { replacementConfirmed?: boolean },
) {
  return requoted || (unlisted(winner) && !model?.replacementConfirmed);
}
interface FallbackConfig {
  session?: object;
  routing?: BuyerRoutingPolicy;
  pinnedNodeId?: string;
}
type Route = Parameters<BuyerRoutePorts<unknown>['select']>[2];
export function fallbackCeilings(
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
export async function withUsableChannel<T>(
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
export function freeInstead<T>(
  select: BuyerRoutePorts<T>['select'],
  config: FallbackConfig,
  winner: BuyerQuoteWinner,
  ...[excluded, signal, policy]: Parameters<BuyerRoutePorts<T>['select']>
) {
  if (winner.quote.offer.reasoning === REASONING_LEVELS.OFF) return undefined;
  return picker(
    select,
    excluded,
    signal,
  )({
    ...unpinned(config, winner.nodeId, policy),
    priceCeilings: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
  });
}
export async function preferred<T>(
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
