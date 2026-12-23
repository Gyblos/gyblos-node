import { useState, type ReactNode } from 'react';

import { modelFamily } from '@gyblos/protocol/model-family';

import { PAYMENT_METHOD } from '../constants';
import { usdcDigits } from '../funding/model';
import { X402_ACTION } from '../x402-model';
import type { ChatSession } from './chat-state';
import { CHAT_ROLE } from './constants';
import { DataCell, TableRow } from './DataTable';
import { FilterChips } from './FilterChips';
import { HISTORY, HISTORY_RANGE, type HistoryRange } from './history-constants';
import { HISTORY_RANGE_OPTIONS, historyDate } from './history-presentation';
import { ArrowsClockwise, ArrowUpRight } from './Icons';
import { Section } from './Management';
import { ModelMark } from './ModelMark';
import { Pagination } from './Pagination';
import { ScrollTable } from './ScrollTable';
import { Button, IconButton, SearchField, StatCard, StatGrid } from './UI';
import {
  measuredMetric,
  modelUsage,
  previousUsageTotals,
  usageReport,
  type UsageEvent,
} from './usage-period';
import type { X402View } from './useX402';

const numbers = new Intl.NumberFormat();
const dates = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

const VIEW = { ACTIVITY: 'activity', MODELS: 'models' } as const;
type UsageView = (typeof VIEW)[keyof typeof VIEW];
const VIEW_OPTIONS = [
  { value: VIEW.ACTIVITY, label: 'By chat' },
  { value: VIEW.MODELS, label: 'By model' },
] as const;
const ACTIVITY_HEADINGS = [
  'Chat',
  'Source',
  'Requests',
  'Tokens',
  'Last activity',
  'Details',
];
const MODEL_HEADINGS = ['Model', 'Requests', 'Tokens', 'Cost'];

type ChatUsage = UsageEvent & { model: string; chargeAtomic: string };

function chatUsage(
  conversations: readonly ChatSession[],
  x402: X402View | undefined,
  onOpenChat: (id: string) => void,
): ChatUsage[] {
  const summary = x402?.state.summary;
  if (!summary?.available) return [];
  const byMessage = new Map(
    conversations.flatMap((chat) =>
      chat.messages
        .filter(
          (message) =>
            message.role === CHAT_ROLE.ASSISTANT &&
            message.paymentMethod === PAYMENT_METHOD.USDC,
        )
        .map(
          (message) =>
            [
              message.id,
              { chat, metrics: message.metrics, model: message.model?.name },
            ] as const,
        ),
    ),
  );
  return summary.records.map((record) => {
    const match = byMessage.get(record.id + '-assistant');
    const metrics = match?.metrics;
    return {
      id: 'usdc-' + (match?.chat.id ?? record.sessionId),
      title: match?.chat.title ?? record.policy.model,
      at: record.at,
      source: 'Chat',
      model: match?.model ?? record.policy.model,
      chargeAtomic: record.chargeAtomic,
      tokens:
        metrics?.inputTokens != null && metrics.outputTokens != null
          ? metrics.inputTokens + metrics.outputTokens
          : null,
      ...(match && { open: () => onOpenChat(match.chat.id) }),
    };
  });
}

function UsageFigures({
  events,
  range,
  now,
  available,
}: {
  events: readonly ChatUsage[];
  range: HistoryRange;
  now: number;
  available: boolean;
}) {
  const { start, totals } = usageReport(events, range, now);
  const previous = previousUsageTotals(events, range, now);
  const count = totals.Chat;
  return (
    <div className="preview-usage-overview">
      <p className="ui-help-text">
        {range === HISTORY_RANGE.ALL
          ? 'All recorded dates'
          : dates.formatRange(start, now)}
      </p>
      <StatGrid>
        <StatCard
          label="Tokens used"
          help="Measured input and output tokens of your chats in the selected period."
          {...measuredMetric(
            available,
            count && !totals.measured ? null : totals.tokens,
            previous &&
              previous.measured === previous.Chat &&
              totals.measured === count
              ? previous.tokens
              : null,
          )}
        />
        <StatCard
          label="Chat requests"
          help="Replies requested from the desktop chat in the selected period."
          {...measuredMetric(available, count, previous?.Chat ?? null)}
        />
        <StatCard
          label="API requests"
          help="Not recorded yet. Connect agents shows what each key has spent."
          value={null}
        />
      </StatGrid>
      {totals.measured < count && (
        <small className="ui-help-text">
          Token counts available for {numbers.format(totals.measured)} of{' '}
          {numbers.format(count)} requests.
        </small>
      )}
    </div>
  );
}

function ModelUsageTable({
  events,
  range,
  now,
  empty,
}: {
  events: readonly ChatUsage[];
  range: HistoryRange;
  now: number;
  empty: ReactNode;
}) {
  const models = modelUsage(events, usageReport([], range, now).start, now);
  return (
    <ScrollTable
      regionLabel="Usage history table"
      caption="Usage by model"
      headings={MODEL_HEADINGS}
      resetKey={range + models.length}
    >
      {models.map((item) => (
        <TableRow key={item.model}>
          <th scope="row">
            <span className="channel-model-cell">
              <ModelMark family={modelFamily(item.model)} name={item.model} />
              <span title={item.model}>{item.model}</span>
            </span>
          </th>
          <DataCell label="Requests">{numbers.format(item.requests)}</DataCell>
          <DataCell label="Tokens">
            {item.measured
              ? numbers.format(item.tokens) +
                (item.measured < item.requests ? '+' : '')
              : '—'}
          </DataCell>
          <DataCell label="Cost">
            {item.cost ? usdcDigits(String(item.cost)) + ' USDC' : 'Free'}
          </DataCell>
        </TableRow>
      ))}
      {!models.length && (
        <TableRow>
          <td colSpan={MODEL_HEADINGS.length}>{empty}</td>
        </TableRow>
      )}
    </ScrollTable>
  );
}

function ChatUsageTable({
  rows,
  resetKey,
  empty,
}: {
  rows: ReturnType<typeof usageReport>['rows'];
  resetKey: string;
  empty: ReactNode;
}) {
  return (
    <ScrollTable
      regionLabel="Usage history table"
      caption="Recorded chat replies"
      headings={ACTIVITY_HEADINGS}
      resetKey={resetKey}
    >
      {rows.map((row) => (
        <TableRow key={row.source + row.id}>
          <th scope="row">
            <span className="preview-chat-title" title={row.title}>
              {row.title}
            </span>
          </th>
          <DataCell label="Source">{row.source}</DataCell>
          <DataCell label="Requests">{numbers.format(row.count)}</DataCell>
          <DataCell label="Tokens">
            {row.measured ? numbers.format(row.tokens) : '—'}
          </DataCell>
          <DataCell label="Last activity">{historyDate(row.at)}</DataCell>
          <DataCell label="Details">
            {row.open && (
              <IconButton
                title="View details"
                label={'View ' + row.title}
                onClick={row.open}
              >
                <ArrowUpRight size={14} />
              </IconButton>
            )}
          </DataCell>
        </TableRow>
      ))}
      {!rows.length && (
        <TableRow>
          <td colSpan={ACTIVITY_HEADINGS.length}>{empty}</td>
        </TableRow>
      )}
    </ScrollTable>
  );
}

function UsageTables({
  view,
  events,
  range,
  now,
  query,
  clear,
}: {
  view: UsageView;
  events: readonly ChatUsage[];
  range: HistoryRange;
  now: number;
  query: string;
  clear(): void;
}) {
  const [page, setPage] = useState(1);
  const [size, setSize] = useState<number>(HISTORY.PAGE_SIZES[0]);
  const needle = query.trim().toLowerCase();
  const matches = events.filter((event) =>
    (event.title + ' ' + event.model).toLowerCase().includes(needle),
  );
  const { rows } = usageReport(matches, range, now);
  const current = Math.min(page, Math.max(1, Math.ceil(rows.length / size)));
  const empty = needle ? (
    <Button onClick={clear}>No matches, clear search</Button>
  ) : (
    'No requests in this period.'
  );
  if (view === VIEW.MODELS)
    return (
      <ModelUsageTable events={matches} range={range} now={now} empty={empty} />
    );
  return (
    <>
      <ChatUsageTable
        rows={rows.slice((current - 1) * size, current * size)}
        resetKey={[query, range, current, size].join('|')}
        empty={empty}
      />
      {rows.length >= HISTORY.PAGE_SIZES[0] && (
        <Pagination
          label="Usage pagination"
          page={current}
          pageSize={size}
          total={rows.length}
          onPage={setPage}
          onPageSize={(value) => {
            setSize(value);
            setPage(1);
          }}
        />
      )}
    </>
  );
}

export function ActivitySessions({
  conversations,
  x402,
  onOpenChat,
}: {
  conversations: ChatSession[];
  x402?: X402View;
  onOpenChat(id: string): void;
}) {
  const [range, setRange] = useState<HistoryRange>(HISTORY_RANGE.MONTH);
  const [view, setView] = useState<UsageView>(VIEW.ACTIVITY);
  const [query, setQuery] = useState('');
  const events = chatUsage(conversations, x402, onOpenChat);
  const now = Date.now();
  return (
    <Section
      title="Usage history"
      action={
        <FilterChips
          segmented
          label="Usage period"
          options={HISTORY_RANGE_OPTIONS}
          value={range}
          onChange={(value) => setRange(value)}
        />
      }
    >
      <UsageFigures
        events={events}
        range={range}
        now={now}
        available={x402?.state.summary.available === true}
      />
      <FilterChips
        label="Group usage by"
        options={VIEW_OPTIONS}
        value={view}
        onChange={(value) => setView(value)}
      />
      <div className="ui-toolbar">
        <SearchField
          label="Search activity"
          placeholder="Search chats or models"
          value={query}
          onValueChange={setQuery}
        />
        <Button
          disabled={x402?.busy}
          onClick={() => void x402?.run({ action: X402_ACTION.STATUS })}
        >
          <ArrowsClockwise size={16} aria-hidden="true" />
          Refresh
        </Button>
      </div>
      <UsageTables
        key={range + view + query}
        view={view}
        events={events}
        range={range}
        now={now}
        query={query}
        clear={() => setQuery('')}
      />
    </Section>
  );
}
