import { useState, useSyncExternalStore } from 'react';

import { DEVNET_USDC } from '@gyblos/config/network';

import { type X402Record } from '../x402-model';
import type { ChatController } from './chat-controller';
import { FilterChips } from './FilterChips';
import {
  HISTORY,
  HISTORY_METHOD,
  HISTORY_PERIOD,
  HISTORY_SOURCE,
  type HistoryMethod,
  type HistoryPeriod,
  type HistorySource,
} from './history-constants';
import { referenceHeading } from './history-presentation';
import { ChoiceMenu, Section } from './Management';
import { Pagination } from './Pagination';
import { ScrollTable } from './ScrollTable';
import { UsdcPaymentRow } from './SpendingPaymentRows';
import type { X402View } from './useX402';

type Props = {
  buyer?: X402View;
  chat: ChatController;
  onChat(id: string): void;
};
type Entry = { at: number; id: string; record: X402Record };
function sourceFilter(source: HistorySource) {
  return source === HISTORY_SOURCE.ALL || source === HISTORY_SOURCE.CHAT;
}
function historyRows(
  { buyer }: Props,
  method: HistoryMethod,
  period: HistoryPeriod,
) {
  const now = Date.now();
  const rows: Entry[] = [];
  const after =
    period === HISTORY_PERIOD.ALL
      ? 0
      : now -
        HISTORY.DAY_MS *
          (period === HISTORY_PERIOD.WEEK
            ? HISTORY.WEEK_DAYS
            : HISTORY.MONTH_DAYS);
  if (buyer?.state.summary.available) {
    for (const record of buyer.state.summary.records)
      if (
        record.at >= after &&
        (method !== HISTORY_METHOD.USDC || record.policy.mint === DEVNET_USDC)
      )
        rows.push({ id: 'usdc-' + record.id, at: record.at, record });
  }
  return rows.sort((left, right) => right.at - left.at);
}
export function SpendingHistory(props: Props) {
  const { buyer } = props;
  const { sessions } = useSyncExternalStore(
    props.chat.subscribe,
    props.chat.getSnapshot,
  );
  const conversations = new Map(
    sessions.flatMap((session) =>
      session.messages.map((message) => [message.id, session] as const),
    ),
  );
  const filters = useHistoryFilters(props);
  const { method, period, source, current, size, filtered, setPage, setSize } =
    filters;
  return (
    <Section title="Payment history">
      <HistoryFilters {...filters} />
      {!buyer?.state.summary.available && (
        <p role="status">USDC history unavailable.</p>
      )}
      <HistoryTable
        rows={filtered.slice((current - 1) * size, current * size)}
        method={method}
        buyer={buyer}
        onChat={(id) => {
          const conversation = conversations.get(id + '-assistant');
          return conversation ? () => props.onChat(conversation.id) : undefined;
        }}
        resetKey={[source, method, period, current, size].join('|')}
      />
      {filtered.length >= HISTORY.PAGE_SIZES[0] && (
        <Pagination
          label="Payment pagination"
          total={filtered.length}
          page={current}
          pageSize={size}
          onPage={setPage}
          onPageSize={(n) => {
            setSize(n);
            setPage(1);
          }}
        />
      )}
    </Section>
  );
}

function HistoryFilters({
  rows,
  source,
  method,
  period,
  setSource,
  setMethod,
  setPeriod,
}: {
  rows: Entry[];
  source: HistorySource;
  method: HistoryMethod;
  period: HistoryPeriod;
  setSource(v: HistorySource): void;
  setMethod(v: HistoryMethod): void;
  setPeriod(v: HistoryPeriod): void;
}) {
  return (
    <div className="ui-toolbar preview-history-filters">
      <FilterChips
        label="Usage source"
        value={source}
        options={Object.values(HISTORY_SOURCE).map((value) => ({
          value,
          label:
            value === HISTORY_SOURCE.ALL
              ? 'All'
              : value === HISTORY_SOURCE.AGENTS
                ? 'API'
                : 'Chat',
          count: rows.filter(() => sourceFilter(value)).length,
        }))}
        onChange={setSource}
      />
      <ChoiceMenu
        label="Payment method"
        value={method}
        options={Object.values(HISTORY_METHOD)}
        onChange={setMethod}
      />
      <ChoiceMenu
        label="Period"
        value={period}
        options={Object.values(HISTORY_PERIOD)}
        onChange={setPeriod}
      />
    </div>
  );
}

function HistoryTable({
  rows,
  method,
  buyer,
  onChat,
  resetKey,
}: {
  rows: Entry[];
  method: HistoryMethod;
  buyer?: X402View;
  onChat(id: string): (() => void) | undefined;
  resetKey: string;
}) {
  return (
    <ScrollTable
      regionLabel="Payment history table"
      caption="Locally recorded payments and authorizations"
      headings={[
        'Date',
        'Source',
        'Method',
        'Amount',
        'Status',
        referenceHeading(method),
        'Details',
      ]}
      resetKey={resetKey}
    >
      {rows.map(
        (row) =>
          buyer && (
            <UsdcPaymentRow
              key={row.id}
              record={row.record}
              buyer={buyer}
              onOpen={onChat(row.record.id)}
            />
          ),
      )}
      {!rows.length && (
        <tr>
          <td colSpan={7}>No matching records.</td>
        </tr>
      )}
    </ScrollTable>
  );
}

function useHistoryFilters(props: Props) {
  const [method, updateMethod] = useState<HistoryMethod>(HISTORY_METHOD.ALL);
  const [period, updatePeriod] = useState<HistoryPeriod>(HISTORY_PERIOD.MONTH);
  const [source, updateSource] = useState<HistorySource>(HISTORY_SOURCE.ALL);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState<number>(HISTORY.PAGE_SIZES[0]);
  const rows = historyRows(props, method, period);
  const filtered = rows.filter(() => sourceFilter(source));
  const current = Math.min(
    page,
    Math.max(1, Math.ceil(filtered.length / size)),
  );
  return {
    method,
    period,
    source,
    current,
    size,
    filtered,
    rows,
    setPage,
    setSize,
    setSource(value: HistorySource) {
      updateSource(value);
      setPage(1);
    },
    setMethod(value: HistoryMethod) {
      updateMethod(value);
      setPage(1);
    },
    setPeriod(value: HistoryPeriod) {
      updatePeriod(value);
      setPage(1);
    },
  };
}
