import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';

import { maximumRises, refuseDearer } from './requote-terms';
import {
  alternative,
  picker,
  refusalOf,
  unlisted,
  withoutDeposit,
} from './usable-channel-choice';

export interface Sparing {
  sparing?: Set<{
    quotes: Set<string>;
    byStopped: boolean;
    freesStopped: boolean;
  }>;
}

function sparedQuotes(state: Sparing, requestId: string) {
  return [...(state.sparing ?? [])].find(({ quotes }) => quotes.has(requestId));
}

function depositLeft(state: Sparing, requestId: string) {
  const spared = sparedQuotes(state, requestId);
  return spared?.byStopped === true && !spared.freesStopped;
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
function requoteRefusal(
  winner: Winner,
  again: Winner | undefined,
  error: unknown,
) {
  if (again?.nodeId !== winner.nodeId) return error;
  try {
    refuseDearer(winner, again);
  } catch (dearer) {
    return dearer;
  }
  return maximumRises(winner, again) ? error : undefined;
}
type Winner = Parameters<BuyerRoutePorts<unknown>['paid']>[0];
export function spareIdle<T>(
  state: Sparing,
  chosen: boolean | undefined,
  {
    usable,
    stopped,
    requote,
    instead,
  }: {
    usable: () => Promise<string[]>;
    stopped: () => string[];
    requote: BuyerRoutePorts<T>['select'];
    instead: (winner: Winner, signal: AbortSignal) => Promise<boolean>;
  },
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
      const { byStopped } = held;
      const spared = { quotes, byStopped, freesStopped: false };
      const sparing = (state.sparing ??= new Set());
      sparing.add(spared);
      try {
        return await ports.paid(winner, signal, ...rest);
      } catch (error) {
        const route = policy();
        if (!byStopped || !route || !refusalOf(error, nodeId).short)
          throw error;
        const pick = picker(requote, new Set(), signal);
        const again = await pick({ ...route, pinnedNodeId: nodeId });
        const refusal = requoteRefusal(winner, again, error);
        if (refusal || !again) {
          if (await instead(winner, signal)) return undefined;
          throw refusal;
        }
        quotes.add(again.quote.offer.requestId);
        spared.freesStopped = true;
        return await ports.paid(again, signal, ...rest);
      } finally {
        sparing.delete(spared);
      }
    },
  };
}
export function otherSeller<T>(
  state: Sparing,
  config: Parameters<typeof alternative>[2],
  asked: () => Parameters<BuyerRoutePorts<T>['select']>[2] | undefined,
  {
    ports,
    pick,
    usable,
    omitted,
    holds,
    tried,
  }: {
    ports: Pick<BuyerRoutePorts<T>, 'select' | 'relist'>;
    pick: BuyerRoutePorts<T>['select'];
    usable: () => Promise<string[]>;
    omitted: () => Promise<Set<string>>;
    holds: (nodeId: string) => Promise<boolean>;
    tried: ReadonlySet<string>;
  },
) {
  return async (
    winner: Winner,
    signal: AbortSignal,
    refusal: ReturnType<typeof refusalOf>,
  ) => {
    const policy = asked();
    if (!policy) return undefined;
    return !refusal.unread && unlisted(winner)
      ? withoutDeposit(ports, config, tried, winner, signal, policy)
      : alternative(pick, usable, config, {
          policy,
          avoid: new Set([...tried, ...(await omitted())]),
          winner,
          signal,
          ...refusal,
          depositFirst: async () =>
            refusal.short &&
            depositLeft(state, winner.quote.offer.requestId) &&
            !(await holds(winner.nodeId)),
        });
  };
}
