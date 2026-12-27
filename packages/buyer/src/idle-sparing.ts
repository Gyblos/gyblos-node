import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';

import { maximumRises, refuseDearer } from './requote-terms';
import type { busySellers } from './turn-waiting';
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
>(
  state: Sparing,
  requote: (first: Winner, limit?: AbortSignal) => Promise<Winner>,
) {
  return async (first: Winner, limit?: AbortSignal) => {
    const next = await requote(first, limit);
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
  { chosen, pinnedNodeId }: { chosen?: boolean; pinnedNodeId?: string },
  {
    requote,
    instead,
    ...holders
  }: Holders & {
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
      const asked = policy();
      const waited = asked?.waitingFor === nodeId && pinnedNodeId !== nodeId;
      if (chosen === true || (asked?.pinnedNodeId === nodeId && !waited))
        return ports.paid(winner, signal, ...rest);
      const held = await heldElsewhere(holders, nodeId);
      if (!held.byOthers && !held.busy)
        return ports.paid(winner, signal, ...rest);
      const quotes = new Set([winner.quote.offer.requestId]);
      const { byStopped } = held;
      const spared = { quotes, byStopped, freesStopped: false };
      const sparing = (state.sparing ??= new Set());
      sparing.add(spared);
      try {
        return await ports.paid(winner, signal, ...rest);
      } catch (error) {
        const route = policy();
        if (
          (held.byOthers && !byStopped) ||
          !route ||
          !refusalOf(error, nodeId).short
        )
          throw error;
        const pick = picker(requote, new Set(), signal);
        const again = await pick({ ...route, pinnedNodeId: nodeId });
        const refusal = requoteRefusal(winner, again, error);
        if (refusal || !again) {
          if (byStopped && (await instead(winner, signal))) return undefined;
          throw refusal;
        }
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
export function otherSeller<T>(
  state: Sparing,
  config: Parameters<typeof alternative>[2],
  asked: () => Parameters<BuyerRoutePorts<T>['select']>[2] | undefined,
  {
    ports,
    pick,
    busy,
    omitted,
    tried,
  }: {
    ports: Pick<BuyerRoutePorts<T>, 'select' | 'relist'>;
    pick: BuyerRoutePorts<T>['select'];
    busy: Pick<
      ReturnType<typeof busySellers>,
      'usable' | 'held' | 'holds' | 'turnFirst' | 'wasShort'
    >;
    omitted: () => Promise<Set<string>>;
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
      : alternative(pick, busy, config, {
          policy,
          avoid: new Set([...tried, ...(await omitted())]),
          winner,
          signal,
          ...refusal,
          busyHolder: () => busy.holds(winner.nodeId),
          shortWallet: busy.wasShort(),
          cheaperTurn: (...held) => busy.turnFirst(winner.nodeId, ...held),
          depositFirst:
            refusal.short && depositLeft(state, winner.quote.offer.requestId),
        });
  };
}
