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
interface Holders {
  usable: () => Promise<string[]>;
  held: () => Promise<string[]>;
  stopped: () => string[];
}
async function heldElsewhere(
  { usable, held: holding, stopped }: Holders,
  sellerNodeId: string,
) {
  const others = (id: string) => id !== sellerNodeId;
  const held = (await usable().catch(() => [])).filter(others);
  const busy = (await holding()).some((id) => others(id) && !held.includes(id));
  const stops = new Set(stopped());
  return {
    byStopped: held.some((id) => stops.has(id)),
    byOthers: held.some((id) => !stops.has(id)),
    busy,
  };
}
export function spareIdle<T>(
  state: Sparing,
  { chosen, pinnedNodeId }: { chosen?: boolean; pinnedNodeId?: string },
  holders: Holders,
  policy: () => Parameters<BuyerRoutePorts<T>['select']>[2] | undefined,
  ports: BuyerRoutePorts<T>,
): BuyerRoutePorts<T> {
  return {
    ...ports,
    async paid(winner, signal, ...rest) {
      const { nodeId } = winner;
      const asked = policy();
      const waited = asked?.waitingFor === nodeId && pinnedNodeId !== nodeId;
      if (chosen === true || (asked?.pinnedNodeId === nodeId && !waited))
        return ports.paid(winner, signal, ...rest);
      const held = await heldElsewhere(holders, nodeId);
      if (!held.byOthers && !held.busy)
        return ports.paid(winner, signal, ...rest);
      const quotes = new Set([winner.quote.offer.requestId]);
      const spared = { quotes, freesStopped: false };
      const sparing = (state.sparing ??= new Set());
      sparing.add(spared);
      try {
        return await ports.paid(winner, signal, ...rest);
      } catch (error) {
        const route = policy();
        if (
          (held.byOthers && !held.byStopped) ||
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
        const now = await heldElsewhere(holders, nodeId);
        if (!now.byOthers) sparing.delete(spared);
        return await ports.paid(again, signal, ...rest);
      } finally {
        sparing.delete(spared);
      }
    },
  };
}
