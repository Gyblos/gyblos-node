import { useState, useSyncExternalStore } from 'react';

import { type X402Record } from '../x402-model';
import type { ChatController } from './chat-controller';
import {
  HISTORY,
  HISTORY_PERIOD,
  type HistoryPeriod,
} from './history-constants';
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
function historyRows(buyer: X402View | undefined, period: HistoryPeriod) {
  const now = Date.now();
  const after =
    period === HISTORY_PERIOD.ALL
      ? 0
      : now -
        HISTORY.DAY_MS *
          (period === HISTORY_PERIOD.WEEK
            ? HISTORY.WEEK_DAYS
            : HISTORY.MONTH_DAYS);
  const rows: Entry[] = [];
  if (buyer?.state.summary.available)
    for (const record of buyer.state.summary.records)
      if (record.at >= after)
        rows.push({ id: 'usdc-' + record.id, at: record.at, record });
  return rows.sort((left, right) => right.at - left.at);
}
export function SpendingHistory(props: Props) {
  const { sessions } = useSyncExternalStore(
    props.chat.subscribe,
    props.chat.getSnapshot,
  );
  const conversations = new Map(
    sessions.flatMap((session) =>
      session.messages.map((message) => [message.id, session] as const),
    ),
  );
  const [period, updatePeriod] = useState<HistoryPeriod>(HISTORY_PERIOD.MONTH);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState<number>(HISTORY.PAGE_SIZES[0]);
  const rows = historyRows(props.buyer, period);
  const current = Math.min(page, Math.max(1, Math.ceil(rows.length / size)));
  return (
    <Section title="Payment history">
      <div className="ui-toolbar preview-history-filters">
        <ChoiceMenu
          label="Period"
          value={period}
          options={Object.values(HISTORY_PERIOD)}
          onChange={(value) => {
            const next = Object.values(HISTORY_PERIOD).find(
              (period) => period === value,
            );
            if (next) updatePeriod(next);
            setPage(1);
          }}
        />
      </div>
      {props.buyer && !props.buyer.state.summary.available && (
        <p role="status">USDC history unavailable.</p>
      )}
      <ScrollTable
        regionLabel="Payment history table"
        caption="Locally recorded payments"
        headings={[
          'Date',
          'Source',
          'Method',
          'Amount',
          'Status',
          'Tx hash',
          'Details',
        ]}
        resetKey={[period, current, size].join('|')}
      >
        {rows.slice((current - 1) * size, current * size).map((row) => {
          const conversation = conversations.get(row.record.id + '-assistant');
          return (
            props.buyer && (
              <UsdcPaymentRow
                key={row.id}
                record={row.record}
                buyer={props.buyer}
                onOpen={
                  conversation ? () => props.onChat(conversation.id) : undefined
                }
              />
            )
          );
        })}
        {!rows.length && (
          <tr>
            <td colSpan={7}>No matching records.</td>
          </tr>
        )}
      </ScrollTable>
      {rows.length >= HISTORY.PAGE_SIZES[0] && (
        <Pagination
          label="Payment pagination"
          total={rows.length}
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
