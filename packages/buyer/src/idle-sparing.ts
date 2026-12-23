import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';

interface Sparing {
  sparing?: Set<Set<string>>;
}

function sparedQuotes(state: Sparing, requestId: string) {
  return [...(state.sparing ?? [])].find((quotes) => quotes.has(requestId));
}

export function idleFreeing(state: Sparing) {
  return (requestId: string) => !sparedQuotes(state, requestId);
}
export function spareRequoted<
  Winner extends { quote: { offer: { requestId: string } } },
>(state: Sparing, requote: (first: Winner) => Promise<Winner>) {
  return async (first: Winner) => {
    const next = await requote(first);
    sparedQuotes(state, first.quote.offer.requestId)?.add(
      next.quote.offer.requestId,
    );
    return next;
  };
}
async function openElsewhere(
  usable: () => Promise<string[]>,
  sellerNodeId: string,
) {
  return (await usable().catch(() => [])).some((id) => id !== sellerNodeId);
}
export function spareIdle<T>(
  state: Sparing,
  chosen: boolean | undefined,
  usable: () => Promise<string[]>,
  policy: () => Parameters<BuyerRoutePorts<T>['select']>[2] | undefined,
  ports: BuyerRoutePorts<T>,
): BuyerRoutePorts<T> {
  return {
    ...ports,
    async paid(winner, ...rest) {
      if (
        chosen === true ||
        policy()?.pinnedNodeId === winner.nodeId ||
        !(await openElsewhere(usable, winner.nodeId))
      )
        return ports.paid(winner, ...rest);
      const quotes = new Set([winner.quote.offer.requestId]);
      const sparing = (state.sparing ??= new Set());
      sparing.add(quotes);
      try {
        return await ports.paid(winner, ...rest);
      } finally {
        sparing.delete(quotes);
      }
    },
  };
}
