import type { ChainFlow } from './chain-shape';
import { chartSlots } from './chart-points';
import type { PaymentSide } from './collector-shape';
import type { CoverageState } from './constants';
import { measured } from './overview-activity';
import type { Slot } from './range';

type Requests = { requests: { headline: number } } | null;
interface Usage {
  coverage: CoverageState | null;
  paid: Requests;
  free: Requests;
}

export function statsRows(
  slots: readonly Slot[],
  usage: readonly Usage[] | null,
  chain: readonly ChainFlow[],
) {
  return chartSlots(slots)
    .map(({ id, label }, index) => {
      const row = usage?.[index];
      const requests = (side: PaymentSide) =>
        row?.[side]?.requests.headline ?? (measured(row?.coverage) ? 0 : null);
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
