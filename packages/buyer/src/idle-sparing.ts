import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';

import { maximumRises, refuseDearer } from './requote-terms';
import { picker, sellerRefusal } from './usable-channel-choice';

export interface Sparing {
  sparing?: Set<{ quotes: Set<string>; freesStopped: boolean }>;
}

function sparedQuotes(state: Sparing, requestId: string) {
  return [...(state.sparing ?? [])].find(({ quotes }) => quotes.has(requestId));
}

export function idleSellersFor(state: Sparing, stopped: () => string[]) {
  return (requestId: string): ReadonlySet<string> | undefined => {
    const spared = sparedQuotes(state, requestId);
    return spared && new Set(spared.freesStopped ? stopped() : []);
  };
}
export function spareRequoted<
  Winner extends { quote: { offer: { requestId: string } } },
>(state: Sparing, requote: (first: Winner) => Promise<Winner>) {
  return async (first: Winner) => {
    const next = await requote(first);
    sparedQuotes(state, first.quote.offer.requestId)?.quotes.add(
      next.quote.offer.requestId,
    );
    return next;
  };
}
async function heldElsewhere(
  usable: () => Promise<string[]>,
  stopped: () => string[],
  sellerNodeId: string,
) {
  const held = (await usable().catch(() => [])).filter(
    (id) => id !== sellerNodeId,
  );
  const stops = new Set(stopped());
  return {
    byStopped: held.some((id) => stops.has(id)),
    byOthers: held.some((id) => !stops.has(id)),
  };
}
export function spareIdle<T>(
  state: Sparing,
  chosen: boolean | undefined,
  {
    usable,
    stopped,
  }: { usable: () => Promise<string[]>; stopped: () => string[] },
  policy: () => Parameters<BuyerRoutePorts<T>['select']>[2] | undefined,
  ports: BuyerRoutePorts<T>,
): BuyerRoutePorts<T> {
  return {
    ...ports,
    async paid(winner, signal, ...rest) {
      const { nodeId } = winner;
      if (chosen === true || policy()?.pinnedNodeId === nodeId)
        return ports.paid(winner, signal, ...rest);
      const held = await heldElsewhere(usable, stopped, nodeId);
      if (!held.byOthers) return ports.paid(winner, signal, ...rest);
      const quotes = new Set([winner.quote.offer.requestId]);
      const spared = { quotes, freesStopped: false };
      const sparing = (state.sparing ??= new Set());
      sparing.add(spared);
      try {
        return await ports.paid(winner, signal, ...rest);
      } catch (error) {
        const route = policy();
        if (
          !held.byStopped ||
          !route ||
          !(error instanceof InsufficientWalletBalanceError) ||
          !sellerRefusal(error, nodeId)
        )
          throw error;
        const again = await picker(
          ports.select,
          new Set(),
          signal,
        )({ ...route, pinnedNodeId: nodeId });
        if (again?.nodeId !== nodeId) throw error;
        refuseDearer(winner, again);
        if (maximumRises(winner, again)) throw error;
        quotes.add(again.quote.offer.requestId);
        spared.freesStopped = true;
        return await ports.paid(again, signal, ...rest);
      } finally {
        sparing.delete(spared);
      }
    },
  };
}
