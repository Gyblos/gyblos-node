import type { BuyerCount, UtcNetworkDay } from '../lib/collector-shape';
import { DISPLAY, PAGING, TIME_ZONE, WINDOW } from '../lib/constants';
import { count } from '../lib/format';
import { tablePager, type ExplorerQuery } from '../lib/paging';
import type { RangeDays } from '../lib/range';
import {
  buyersText,
  completeDaysText,
  periodColumn,
  relayText,
} from '../lib/usage';
import { pagedRows, Pager } from './pager';
import {
  EmptyRow,
  numberCell,
  SectionTitle,
  SideCells,
  sideColumns,
  Table,
  timeCell,
} from './ui';

interface BuyerDay {
  day: string;
  free: BuyerCount | null;
  paid: BuyerCount | null;
  relay?: string;
}

export function UtcBuyersTable({
  query,
  rows,
  days,
  relay = false,
}: {
  query: ExplorerQuery;
  rows: readonly BuyerDay[];
  days: RangeDays;
  relay?: boolean;
}) {
  const head = [
    { label: periodColumn(WINDOW.units.DAY, TIME_ZONE.utc) },
    ...sideColumns('Buyers'),
    ...(relay ? [{ label: 'Relay', right: true }] : []),
  ];
  const active = rows
    .filter((row) => row.free || row.paid || row.relay)
    .reverse();
  const page = pagedRows(query, 'utcDaily', active);
  return (
    <>
      <SectionTitle
        id={PAGING.anchors.utcDaily}
        title="By complete UTC day"
        meta={completeDaysText(days)}
      />
      <Table
        minWidth={DISPLAY.narrowTable}
        head={head}
        footer={
          <Pager
            label="By complete UTC day"
            view={tablePager(query, 'utcDaily', page)}
          />
        }
      >
        {active.length ? null : (
          <EmptyRow columns={head.length}>
            No buyers in these UTC days.
          </EmptyRow>
        )}
        {page.rows.map((row) => (
          <tr key={row.day} className="border-t border-line">
            <td className={timeCell}>
              <time dateTime={row.day}>{row.day}</time>
            </td>
            <SideCells free={row.free} paid={row.paid} show={buyersText} />
            {relay ? <td className={numberCell}>{row.relay}</td> : null}
          </tr>
        ))}
      </Table>
      <p className="mt-2 text-xs text-dim">
        Buyers are distinct per day and side, never added up; counts below{' '}
        {DISPLAY.minPublicBuyers} are withheld and shown as &lt;{' '}
        {DISPLAY.minPublicBuyers}.
      </p>
    </>
  );
}

export function ProgramDaysTable({
  query,
  rows,
  days,
}: {
  query: ExplorerQuery;
  rows: readonly {
    day: string;
    program: { transactions: number } | null;
  }[];
  days: RangeDays;
}) {
  const head = [
    { label: periodColumn(WINDOW.units.DAY, TIME_ZONE.utc) },
    { label: 'All program txs', right: true },
  ];
  const active = rows.filter((row) => row.program).reverse();
  const page = pagedRows(query, 'chainUtcDaily', active);
  return (
    <section
      id={PAGING.anchors.chainUtcDaily}
      className="mt-8 scroll-mt-4"
      aria-labelledby="program-utc-days-title"
    >
      <Table
        heading={
          <h3 id="program-utc-days-title" className="text-title-3-medium">
            Payments program by complete UTC day
          </h3>
        }
        minWidth={DISPLAY.narrowTable}
        head={head}
        footer={
          <Pager
            label="Payments program by complete UTC day"
            view={tablePager(query, 'chainUtcDaily', page)}
          />
        }
      >
        {active.length ? null : (
          <EmptyRow columns={head.length}>
            No program transactions in these UTC days.
          </EmptyRow>
        )}
        {page.rows.map((row) => (
          <tr key={row.day} className="border-t border-line">
            <td className={timeCell}>
              <time dateTime={row.day}>{row.day}</time>
            </td>
            <td className={numberCell}>
              {row.program ? count(row.program.transactions) : '—'}
            </td>
          </tr>
        ))}
      </Table>
      <p className="mt-2 text-xs text-dim">
        Every transaction of the payments program, anyone&apos;s traffic, not
        only Gyblos channels. {completeDaysText(days)}.
      </p>
    </section>
  );
}

export function NetworkUtcDays({
  query,
  days,
  range,
}: {
  query: ExplorerQuery;
  days: UtcNetworkDay[];
  range: RangeDays;
}) {
  return (
    <UtcBuyersTable
      query={query}
      days={range}
      relay
      rows={days.map((day) => ({
        ...day,
        ...(day.observed ? { relay: relayText(day) } : {}),
      }))}
    />
  );
}
