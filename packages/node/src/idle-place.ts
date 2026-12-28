import {
  BATCH_SESSION_DEFAULTS,
  SELLER_IDLE_PLACE,
} from '@gyblos/config/batch-session';
import {
  batchSessionTerminal,
  type BatchSellerRegistryEntry,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

type Entries = readonly BatchSellerRegistryEntry[];
interface Closing {
  until: number;
  channelId?: string;
}

function byQuietest(
  { stored: one }: BatchSellerRegistryEntry,
  { stored: other }: BatchSellerRegistryEntry,
) {
  if (one.lastActivity !== other.lastActivity)
    return one.lastActivity - other.lastActivity;
  const difference =
    BigInt(one.snapshot.cumulativeAtomic) -
    BigInt(other.snapshot.cumulativeAtomic);
  return difference < 0n ? -1 : Number(difference > 0n);
}

const holds = (entries: Entries, channelId: string) =>
  entries.some(
    ({ stored }) =>
      stored.snapshot.channelId === channelId && !batchSessionTerminal(stored),
  );

export function createIdlePlaces(
  now: () => number,
  closeQuiet: (
    buyerNodeId: string,
    starting: () => boolean,
  ) => Promise<void> | undefined,
) {
  const { quietMs, maxCloses, windowMs } = SELLER_IDLE_PLACE;
  const { closeMs } = BATCH_SESSION_DEFAULTS;
  let closes: { channelId: string; at: number }[] = [];
  let closing: Closing | undefined;
  const quietest = (entries: Entries) =>
    entries
      .filter(
        ({ stored }) =>
          stored.snapshot.state === SESSION_STATES.OPEN &&
          !stored.pending &&
          now() - stored.lastActivity >= quietMs &&
          !closes.some(
            (close) => close.channelId === stored.snapshot.channelId,
          ),
      )
      .sort(byQuietest);
  const free = async (own: Closing, entries: Entries) => {
    for (const { buyerNodeId, stored } of quietest(entries)) {
      const { channelId } = stored.snapshot;
      const starting = () => {
        if (closing !== own) return false;
        const at = now();
        own.until = at + closeMs;
        own.channelId = channelId;
        closes.push({ channelId, at });
        return true;
      };
      try {
        await closeQuiet(buyerNodeId, starting);
      } catch (error) {
        if (own.channelId) throw error;
      }
      if (own.channelId) return;
    }
  };
  return {
    request(entries: Entries, whileFull: () => Promise<Entries>) {
      const at = now();
      closes = closes.filter((close) => at - close.at < windowMs);
      if (closing?.channelId && !holds(entries, closing.channelId))
        closing = undefined;
      if (closes.length >= maxCloses || (closing && at < closing.until)) return;
      if (!quietest(entries).length) return;
      const own: Closing = { until: at + closeMs };
      const done = () => {
        if (closing === own) closing = undefined;
      };
      closing = own;
      whileFull()
        .then((held) => free(own, held))
        .then(done, () => {
          if (!own.channelId) done();
        });
    },
  };
}
