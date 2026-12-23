import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import {
  SESSION_CODES,
  UnsentChannelLimitError,
} from '@gyblos/protocol/payment-session';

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
export async function withoutDeposit<T>(
  { select, relist }: Pick<BuyerRoutePorts<T>, 'select' | 'relist'>,
  tried: ReadonlySet<string>,
  winner: KeptWinner,
  ...[signal, route]: [AbortSignal, Parameters<BuyerRoutePorts<T>['select']>[2]]
) {
  try {
    return await select(tried, signal, route);
  } catch (error) {
    signal.throwIfAborted();
    if (!(await relist?.(error, signal))) return undefined;
  }
  const others = new Set([...tried].filter((id) => id !== winner.nodeId));
  const found = await picker(select, others, signal)(route);
  return found?.nodeId === winner.nodeId && unlisted(found)
    ? picker(select, tried, signal)(route)
    : found;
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
