import type { ChainFlow } from './chain-shape';
import { chartSlots } from './chart-points';
import type { Slot } from './range';

type Requests = { requests: { headline: number } } | null;

export function statsRows(
  slots: readonly Slot[],
  usage: readonly { paid: Requests; free: Requests }[] | null,
  chain: readonly ChainFlow[],
) {
  return chartSlots(slots)
    .map(({ id, label }, index) => {
      const requests = (side: 'paid' | 'free') =>
        usage && (usage[index]?.[side]?.requests.headline ?? 0);
      const flow = chain[index];
      return {
        id,
        label,
        paid: requests('paid'),
        free: requests('free'),
        settled: flow?.settled ?? null,
        paidOut: flow?.paidOut ?? null,
        fees: flow?.fees ?? null,
        opens: flow?.opens ?? null,
      };
    })
    .filter((row) =>
      [row.paid, row.free, row.settled, row.paidOut, row.fees, row.opens].some(
        Boolean,
      ),
    )
    .reverse();
}
