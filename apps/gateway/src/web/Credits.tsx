import {
  Activity01Icon,
  CheckmarkCircle02Icon,
  PlusSignIcon,
  Wallet01Icon,
} from '@hugeicons/core-free-icons';
import { useEffect, useState } from 'react';

import { CREDIT_EVENT, CREDITS, PATHS } from '../constants';
import { Copy, date, Icon, Loading, Notice, PageHeader } from './common';
import { Alert, AlertDescription } from './components/ui/alert';
import { Badge } from './components/ui/badge';
import { Button } from './components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from './components/ui/card';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from './components/ui/empty';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './components/ui/table';
import { MOVEMENTS, PAYMENT_NAMES } from './constants';
import {
  consoleClient,
  creditBalance,
  errorText,
  type Balance,
  type Topup,
} from './data';
import { useInteractions } from './interactions';
import { TopupDialog } from './TopupDialog';
import { creditAmount } from './view';
import type { Props } from './Workspace';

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
    <Card className="gap-0 pb-0">
      <CardHeader className="pb-4">
        <CardTitle>Recent top-ups</CardTitle>
        <CardDescription>
          Check a pending payment before sending money again.
        </CardDescription>
      </CardHeader>
      <CardContent className="max-h-80 overflow-y-auto px-0">
        <Table aria-label="Recent top-ups">
          <TableHeader>
            <TableRow>
              <TableHead>Amount</TableHead>
              <TableHead className="hidden @lg/table:table-cell">
                Order
              </TableHead>
              <TableHead className="hidden @2xl/table:table-cell">
                Created
              </TableHead>
              <TableHead className="text-right">Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {balance.orders.map((order) => (
              <TableRow key={order.id}>
                <TableCell>
                  <strong className="tabular-nums">
                    {creditAmount(order.cents * CREDITS.microsPerCent)}
                  </strong>
                  <span className="data-sub">
                    {PAYMENT_NAMES[order.method]}
                  </span>
                  <span className="data-sub @2xl/table:hidden">
                    {date(order.created, true)}
                  </span>
                </TableCell>
                <TableCell className="hidden @lg/table:table-cell">
                  <span className="flex items-center gap-1">
                    <code className="data-name" title={order.id}>
                      {order.id}
                    </code>
                    <Copy compact text={order.id} label="Copy order ID" />
                  </span>
                </TableCell>
                <TableCell className="hidden @2xl/table:table-cell">
                  {date(order.created, true)}
                </TableCell>
                <TableCell>
                  <div className="flex flex-col items-end gap-1">
                    <Badge variant={order.credited ? 'success' : 'warning'}>
                      {order.credited ? 'Credited' : 'Pending'}
                    </Badge>
                    {!order.credited &&
                      balance.methods.includes(order.method) && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => check(order)}
                        >
                          Check payment
                        </Button>
                      )}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function Movement({ entry }: { entry: Balance['entries'][number] }) {
  return (
    <TableRow>
      <TableCell>
        <strong className="whitespace-normal">{MOVEMENTS[entry.kind]}</strong>
        <span className="data-sub">{date(entry.created, true)}</span>
      </TableCell>
      <TableCell className="hidden @lg/table:table-cell">
        <span className="flex items-center gap-1">
          <code className="data-name" title={entry.ref}>
            {entry.ref}
          </code>
          <Copy
            compact
            text={entry.ref}
            label={
              entry.kind === CREDIT_EVENT.TOPUP
                ? 'Copy order ID'
                : 'Copy request ID'
            }
          />
        </span>
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {creditAmount(entry.amountMicros)}
        <span className="mt-1 flex justify-end @lg/table:hidden">
          <Copy compact text={entry.ref} label="Copy reference" />
        </span>
      </TableCell>
      <TableCell className="hidden text-right tabular-nums @md/table:table-cell">
        {creditAmount(entry.availableMicros)}
      </TableCell>
      <TableCell className="hidden text-right tabular-nums @2xl/table:table-cell">
        {creditAmount(entry.heldMicros)}
      </TableCell>
    </TableRow>
  );
}

function Transactions({ entries }: { entries: Balance['entries'] }) {
  return (
    <Card className="gap-0 pb-0">
      <CardHeader className="pb-4">
        <CardTitle>Balance history</CardTitle>
        <CardDescription>
          Only the final charge counts toward your spending. Reservations
          temporarily reduce your available credits.
        </CardDescription>
      </CardHeader>
      <CardContent className="px-0">
        {entries.length ? (
          <Table aria-label="Balance history">
            <TableHeader>
              <TableRow>
                <TableHead>Movement</TableHead>
                <TableHead className="hidden @lg/table:table-cell">
                  Reference
                </TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead className="hidden text-right @md/table:table-cell">
                  Available after
                </TableHead>
                <TableHead className="hidden text-right @2xl/table:table-cell">
                  Held after
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries.map((entry) => (
                <Movement key={entry.kind + '/' + entry.ref} entry={entry} />
              ))}
            </TableBody>
          </Table>
        ) : (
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
        )}
      </CardContent>
    </Card>
  );
}

function useBalance(workspace: string, now: number) {
  const [balance, set] = useState<Balance>();
  const [error, warn] = useState('');
  useEffect(() => {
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
  }, [workspace, now]);
  return { balance, error };
}

export function Credits({
  account,
  refresh,
}: Pick<Props, 'account' | 'refresh'>) {
  const { balance, error } = useBalance(account.workspace, account.now);
  const activity = useInteractions();
  const [selected, show] = useState<Topup | null>();
  const [receipt, setReceipt] = useState('');
  function open(order: Topup | null) {
    if (!order) activity?.topup();
    setReceipt('');
    show(order);
  }
  function success(cents: number) {
    setReceipt(
      creditAmount(cents * CREDITS.microsPerCent) +
        ' credited to this workspace.',
    );
    show(undefined);
    refresh();
  }
  const canAdd = balance && !balance.frozen && balance.methods.length > 0;
  return (
    <>
      <PageHeader
        title="Credits"
        description="Prepaid USD credits for inference. You can’t withdraw or transfer them."
      >
        {canAdd && (
          <Button onClick={() => open(null)}>
            <Icon icon={PlusSignIcon} data-icon="inline-start" />
            Add credits
          </Button>
        )}
      </PageHeader>
      <Notice text={error} />
      {error && (
        <div>
          <Button onClick={refresh} variant="outline">
            Refresh balance
          </Button>
        </div>
      )}
      {receipt && (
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
          {selected !== undefined && (
            <TopupDialog
              balance={balance}
              existing={selected}
              dismiss={() => show(undefined)}
              success={success}
              refresh={refresh}
            />
          )}
        </>
      )}
    </>
  );
}
