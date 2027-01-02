import {
  Activity01Icon,
  CheckmarkCircle02Icon,
  Wallet01Icon,
} from '@hugeicons/core-free-icons';
import { useEffect, useState } from 'react';

import { CREDIT_EVENT, CREDITS, PATHS } from '../constants';
import { AddCredits } from './AddCredits';
import { Copy, date, Icon, Loading, Notice, PageHeader } from './common';
import { Alert, AlertDescription } from './components/ui/alert';
import { Badge } from './components/ui/badge';
import { Button } from './components/ui/button';
import { Card, CardContent } from './components/ui/card';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from './components/ui/empty';
import { MOVEMENTS, PAYMENT_NAMES } from './constants';
import {
  consoleClient,
  creditBalance,
  errorText,
  type Balance,
  type Topup,
} from './data';
import { DataTable, type Column } from './DataTable';
import { TopupDialog } from './TopupDialog';
import { creditAmount } from './view';

function Funds({ balance }: { balance: Balance }) {
  return (
    <Card className="py-0">
      <CardContent className="grid grid-cols-1 divide-y px-0 min-[30rem]:grid-cols-2 min-[30rem]:divide-x min-[30rem]:divide-y-0">
        <div className="summary-cell">
          <span className="flex items-center gap-2">
            <Icon icon={Wallet01Icon} />{' '}
            {balance.frozen ? 'Account balance' : 'Available'}
          </span>
          <strong>{creditAmount(balance.availableMicros)}</strong>
          <small>
            {balance.frozen ? 'Spending paused' : 'For managed models'}
          </small>
        </div>
        <div className="summary-cell">
          <span className="flex items-center gap-2">
            <Icon icon={Activity01Icon} /> On hold
          </span>
          <strong>{creditAmount(balance.heldMicros)}</strong>
          <small>Reserved for requests in progress or under review</small>
        </div>
      </CardContent>
    </Card>
  );
}

function Topups({
  balance,
  check,
}: {
  balance: Balance;
  check: (item: Topup) => void;
}) {
  if (!balance.orders.length) return null;
  return (
    <Card className="gap-0 py-0">
      <DataTable
        label="Recent top-ups"
        noun="top-ups"
        title="Recent top-ups"
        description="Check a pending payment before sending money again."
        rows={balance.orders}
        rowKey={(order) => order.id}
        text={(order) => PAYMENT_NAMES[order.method] + ' ' + order.id}
        columns={[
          {
            label: 'Amount',
            value: (order) => order.cents,
            cell: (order) => (
              <>
                <strong className="tabular-nums">
                  {creditAmount(order.cents * CREDITS.microsPerCent)}
                </strong>
                <span className="data-sub">{PAYMENT_NAMES[order.method]}</span>
                <span className="data-sub @2xl/table:hidden">
                  {date(order.created, true)}
                </span>
              </>
            ),
          },
          {
            label: 'Order',
            className: 'hidden @lg/table:table-cell',
            cell: (order) => <Reference id={order.id} label="Copy order ID" />,
          },
          {
            label: 'Created',
            className: 'hidden @2xl/table:table-cell',
            value: (order) => order.created,
            cell: (order) => date(order.created, true),
          },
          {
            label: 'Status',
            className: 'text-right',
            value: (order) => Number(order.credited),
            cell: (order) => (
              <div className="flex flex-col items-end gap-1">
                <Badge variant={order.credited ? 'success' : 'warning'}>
                  {order.credited ? 'Credited' : 'Pending'}
                </Badge>
                {!order.credited && balance.methods.includes(order.method) && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => check(order)}
                  >
                    Check payment
                  </Button>
                )}
              </div>
            ),
          },
        ]}
      />
    </Card>
  );
}

function Reference({ id, label }: { id: string; label: string }) {
  return (
    <span className="flex items-center gap-1">
      <code className="data-name" title={id}>
        {id}
      </code>
      <Copy compact text={id} label={label} />
    </span>
  );
}
const movements: Column<Balance['entries'][number]>[] = [
  {
    label: 'Movement',
    value: (entry) => MOVEMENTS[entry.kind],
    cell: (entry) => (
      <>
        <strong className="whitespace-normal">{MOVEMENTS[entry.kind]}</strong>
        <span className="data-sub">{date(entry.created, true)}</span>
      </>
    ),
  },
  {
    label: 'Reference',
    className: 'hidden @lg/table:table-cell',
    cell: (entry) => (
      <Reference
        id={entry.ref}
        label={
          entry.kind === CREDIT_EVENT.TOPUP
            ? 'Copy order ID'
            : 'Copy request ID'
        }
      />
    ),
  },
  {
    label: 'Amount',
    className: 'text-right tabular-nums',
    value: (entry) => entry.amountMicros,
    cell: (entry) => (
      <>
        {creditAmount(entry.amountMicros)}
        <span className="mt-1 flex justify-end @lg/table:hidden">
          <Copy compact text={entry.ref} label="Copy reference" />
        </span>
      </>
    ),
  },
  {
    label: 'Available after',
    className: 'hidden text-right tabular-nums @md/table:table-cell',
    value: (entry) => entry.availableMicros,
    cell: (entry) => creditAmount(entry.availableMicros),
  },
  {
    label: 'Held after',
    className: 'hidden text-right tabular-nums @2xl/table:table-cell',
    value: (entry) => entry.heldMicros,
    cell: (entry) => creditAmount(entry.heldMicros),
  },
];
function Transactions({ entries }: { entries: Balance['entries'] }) {
  return (
    <Card className="gap-0 py-0">
      <DataTable
        label="Balance history"
        noun="movements"
        title="Balance history"
        description="Only the final charge counts toward your spending. Reservations temporarily reduce your available credits."
        rows={entries}
        columns={movements}
        rowKey={(entry) => entry.kind + '/' + entry.ref}
        text={(entry) => MOVEMENTS[entry.kind] + ' ' + entry.ref}
        filter={{
          label: 'Filter by movement',
          items: [
            { label: 'All movements', value: '' },
            ...Object.entries(MOVEMENTS).map(([value, label]) => ({
              value,
              label,
            })),
          ],
          match: (entry, kind) => entry.kind === kind,
        }}
        empty={
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Icon icon={Wallet01Icon} />
              </EmptyMedia>
              <EmptyTitle>No transactions yet</EmptyTitle>
              <EmptyDescription>
                Your confirmed top-ups, reservations and inference charges will
                appear here.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        }
      />
    </Card>
  );
}

export function useBalance(workspace: string, now: number, enabled: boolean) {
  const [balance, set] = useState<Balance>();
  const [error, warn] = useState('');
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    void consoleClient(workspace)
      .call(PATHS.credits, creditBalance, undefined, signal)
      .then((value) => {
        if (!signal.aborted) {
          set(value);
          warn('');
        }
      })
      .catch((problem) => {
        if (!signal.aborted) {
          set(undefined);
          warn(errorText(problem));
        }
      });
    return () => controller.abort();
  }, [workspace, now, enabled]);
  return { balance, error };
}

interface CreditsProps extends ReturnType<typeof useBalance> {
  refresh: () => void;
  adding: boolean;
}
export function Credits({ balance, error, refresh, adding }: CreditsProps) {
  const [selected, show] = useState<Topup>();
  const [receipt, setReceipt] = useState('');
  function open(order: Topup) {
    setReceipt('');
    show(order);
  }
  function dismiss() {
    show(undefined);
    if (adding) window.location.replace('#credits');
  }
  function success(cents: number) {
    setReceipt(
      creditAmount(cents * CREDITS.microsPerCent) +
        ' credited to this workspace.',
    );
    dismiss();
    refresh();
  }
  const canAdd = !!balance && !balance.frozen && balance.methods.length > 0;
  return (
    <>
      <PageHeader
        title="Credits"
        description="Prepaid USD credits for inference. You can’t withdraw or transfer them."
      >
        {canAdd && <AddCredits />}
      </PageHeader>
      <Notice text={error} />
      {error && (
        <div>
          <Button onClick={refresh} variant="outline">
            Refresh balance
          </Button>
        </div>
      )}
      {receipt && !adding && (
        <Alert role="status">
          <Icon icon={CheckmarkCircle02Icon} />
          <AlertDescription>{receipt}</AlertDescription>
        </Alert>
      )}
      {!balance && !error && <Loading label="Checking credits" />}
      {balance && (
        <>
          <Funds balance={balance} />
          {balance.frozen ? (
            <Notice text="A payment is under review. Spending and top-ups are paused. You can still check a pending payment." />
          ) : (
            !balance.methods.length && (
              <Alert role="note">
                <AlertDescription>
                  Top-ups are currently unavailable.
                </AlertDescription>
              </Alert>
            )
          )}
          <Topups balance={balance} check={open} />
          <Transactions entries={balance.entries} />
          {(selected || (adding && canAdd)) && (
            <TopupDialog
              balance={balance}
              existing={selected ?? null}
              dismiss={dismiss}
              success={success}
              refresh={refresh}
            />
          )}
        </>
      )}
    </>
  );
}
