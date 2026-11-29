import { usdcDecimal } from '../lib/format';
import { rangeOf, statsBreakdownHref, type ExplorerQuery } from '../lib/paging';
import { periodBars } from '../lib/period-bars';
import { requestWindow } from '../lib/request-window';
import { interval, readComparison } from './activity-report';
import { OverviewChart } from './overview-chart';
import { SectionTitle } from './ui';

export async function Overview({ query }: { query: ExplorerQuery }) {
  const days = rangeOf(query, 'overview');
  const chartRange = query.ranges.chart ?? days;
  const [cards, chart, range] = await Promise.all([
    readComparison(days),
    readComparison(chartRange),
    requestWindow(chartRange),
  ]);
  const { format, now } = range;
  const { dates, slots, source, activity, paid, paidNotes, chain } =
    chart.period;
  return (
    <section aria-label="Period activity">
      <SectionTitle
        title="Period activity"
        meta={interval(cards.period.slots, format, now)}
        range={{ section: 'overview', days }}
      />
      <OverviewChart
        points={periodBars(
          activity.points.map((point, index) => {
            const amount = paid.points[index];
            const paidNote = paidNotes[index];
            return {
              ...point,
              paidOut: amount == null ? null : usdcDecimal(amount),
              ...(paidNote ? { paidNote } : {}),
            };
          }),
          slots,
        )}
        metrics={cards.metrics}
        chartMetrics={chart.metrics}
        globalDays={days}
        chartOverride={query.ranges.chart}
        chartDates={interval(slots, format, now)}
        unit={range.window.unit}
        links={{
          tokens: statsBreakdownHref('tokens', chartRange),
          requests: statsBreakdownHref('requests', chartRange),
          paidOut: statsBreakdownHref('paidOut', chartRange),
        }}
        receiptNote={
          source
            ? `Published receipts · ${activity.daysObserved} of ${dates.length} periods with observations`
            : 'Receipt data unavailable'
        }
        paymentNote={
          chain.error
            ? 'Chain data unavailable'
            : paid.complete && dates.length
              ? 'Indexed on-chain payouts'
              : 'Partial chain history'
        }
      />
    </section>
  );
}
