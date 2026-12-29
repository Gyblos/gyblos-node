import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';

import { maximumRises, refuseDearer } from './requote-terms';
import type { busySellers } from './turn-waiting';
import {
  alternative,
  askingOnly,
  FREE_ONLY,
  picker,
  refusalOf,
  unlisted,
  withoutDeposit,
} from './usable-channel-choice';

interface Spared {
  quotes: Set<string>;
  depositFirst: boolean;
}
export interface Sparing {
  sparing?: Set<Spared>;
}

function sparedQuotes(state: Sparing, requestId: string) {
  return [...(state.sparing ?? [])].find(({ quotes }) => quotes.has(requestId));
}

export function sparesIdleFor(state: Sparing) {
  return (requestId: string) => sparedQuotes(state, requestId) !== undefined;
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
  const open = held.filter((id) => !stops.has(id));
  return { open, byStopped: open.length < held.length, busy };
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
    instead: (
      winner: Winner,
      signal: AbortSignal,
      refusal: ReturnType<typeof refusalOf>,
    ) => Promise<boolean>;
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
      if (held.open.length === 0 && !held.busy)
        return ports.paid(winner, signal, ...rest);
      const spared = {
        quotes: new Set([winner.quote.offer.requestId]),
        depositFirst: held.byStopped,
      };
      const sparing = (state.sparing ??= new Set());
      sparing.add(spared);
      try {
        return await ports.paid(winner, signal, ...rest);
      } catch (error) {
        const route = policy();
        const refused = refusalOf(error, nodeId);
        if (!route || !refused.short) throw error;
        const pick = picker(requote, new Set(), signal);
        const again = await pick(askingOnly(route, nodeId));
        const refusal = requoteRefusal(winner, again, error);
        if (refusal || !again) {
          if (spared.depositFirst && (await instead(winner, signal, FREE_ONLY)))
            return undefined;
          throw refusal;
        }
        spared.depositFirst = true;
        const now = await heldElsewhere(holders, nodeId);
        const late = now.open.some((id) => !held.open.includes(id));
        if (late && (await instead(winner, signal, refused))) return undefined;
        sparing.delete(spared);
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
            refusal.short &&
            sparedQuotes(state, winner.quote.offer.requestId)?.depositFirst ===
              true,
        });
  };
}
