import { ArrowUpRight01Icon, RefreshIcon } from '@hugeicons/core-free-icons';
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useRef, useState } from 'react';

import { CREDITS, METHODS, PATHS } from '../constants';
import { Copy, Icon, Modal, Notice, useClient } from './common';
import { Alert, AlertDescription } from './components/ui/alert';
import { Button, buttonVariants } from './components/ui/button';
import { DialogFooter } from './components/ui/dialog';
import { Spinner } from './components/ui/spinner';
import { PAYMENT_NAMES, UI } from './constants';
import {
  errorText,
  paymentInstructions,
  paymentStatus,
  type Balance,
  type Topup,
} from './data';
import { TopupForm } from './TopupForm';
import {
  creditAmount,
  paymentLink,
  paymentQr,
  reopenable,
  type PaymentOrder,
} from './view';

interface PaymentProps {
  balance: Balance;
  existing: Topup | null;
  refresh: () => void;
  dismiss: () => void;
  success: (cents: number) => void;
}
function PaymentLink({ order, href }: { order: PaymentOrder; href: string }) {
  const native = order.method === METHODS.USDC;
  const qr = paymentQr(order, href);
  return (
    <>
      {qr && (
        <div className="flex justify-center">
          <QRCodeSVG
            {...qr}
            className="h-auto max-w-full"
            role="img"
            aria-label={qr.title}
          />
        </div>
      )}
      <Alert role="note">
        <AlertDescription>
          {native
            ? 'Scan the code or open the link in a Solana Pay wallet. Send only once. Manual transfers can’t be matched to your order.'
            : 'Complete your payment in Stripe Checkout. Return here to check the payment.'}
        </AlertDescription>
      </Alert>
      <div className="flex flex-wrap items-center gap-2">
        <a className={buttonVariants()} href={href} rel="noreferrer noopener">
          {native ? 'Open wallet' : 'Continue to Stripe'}
          <Icon icon={ArrowUpRight01Icon} data-icon="inline-end" />
        </a>
        {native && <Copy text={href} label="Copy payment link" />}
      </div>
    </>
  );
}
function amount(order: PaymentOrder) {
  return order.method === METHODS.USDC
    ? (order.cents / CREDITS.centsPerDollar).toFixed(UI.decimals) + ' USDC'
    : creditAmount(order.cents * CREDITS.microsPerCent);
}
function Details({
  order,
  link,
  busy,
  error,
  dismiss,
  check,
  recover,
}: {
  order: PaymentOrder;
  link?: string;
  busy: boolean;
  error: string;
  dismiss: () => void;
  check: () => void;
  recover?: () => void;
}) {
  return (
    <>
      <dl className="details">
        <dt>Payment</dt>
        <dd>{amount(order)}</dd>
        <dt>Credits</dt>
        <dd>{creditAmount(order.cents * CREDITS.microsPerCent)} USD</dd>
        <dt>Order ID</dt>
        <dd className="flex items-center gap-1">
          <code>{order.id}</code>
          <Copy compact text={order.id} label="Copy order ID" />
        </dd>
      </dl>
      {link ? (
        <PaymentLink order={order} href={link} />
      ) : (
        !error && (
          <p role="status">
            {busy
              ? 'Checking payment…'
              : 'Payment is pending. If you already paid, wait for confirmation and check again. Do not pay twice.'}
          </p>
        )
      )}
      {!!recover && !link && !error && !busy && (
        <div>
          <Button type="button" variant="outline" onClick={recover}>
            Show payment link
          </Button>
        </div>
      )}
      <Notice text={error} />
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          onClick={dismiss}
          disabled={busy}
        >
          Close
        </Button>
        <Button type="button" disabled={busy} onClick={check}>
          {busy ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <Icon icon={RefreshIcon} data-icon="inline-start" />
          )}
          Check payment
        </Button>
      </DialogFooter>
    </>
  );
}

function usePayment({ existing, balance, refresh, success }: PaymentProps) {
  const { call } = useClient();
  const [order, setOrder] = useState<PaymentOrder | undefined>(
    existing ?? undefined,
  );
  const [link, setLink] = useState<string>();
  const [busy, setBusy] = useState(!!existing);
  const [error, warn] = useState('');
  const active = useRef<AbortController>(undefined);
  const paid =
    order &&
    balance.orders.some((item) => item.id === order.id && item.credited);
  const canPay =
    !balance.frozen &&
    (order
      ? balance.methods.includes(order.method)
      : balance.methods.length > 0);
  async function perform(item: PaymentOrder, checking: boolean) {
    if (active.current || (!checking && !canPay)) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    warn('');
    setBusy(true);
    try {
      if (checking) {
        setLink(undefined);
        const result = await call(
          PATHS.checkTopup,
          paymentStatus,
          { id: item.id },
          signal,
        );
        if (!signal.aborted && result.credited) success(item.cents);
      } else {
        const { id, cents, method } = item;
        const response = await call(
          PATHS.topups,
          paymentInstructions,
          { id, cents, method, confirm: true },
          signal,
        );
        if (signal.aborted) return;
        const href = paymentLink(item, response);
        if (!href) return success(cents);
        setOrder(item);
        setLink(href);
        refresh();
      }
    } catch (problem) {
      if (!signal.aborted) warn(errorText(problem));
    } finally {
      if (!signal.aborted) {
        active.current = undefined;
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    if (existing) void perform(existing, true);
    return () => {
      active.current?.abort();
      active.current = undefined;
    };
  }, [existing]);
  useEffect(() => {
    if (paid && order) success(order.cents);
  }, [paid, order, success]);
  return { order, link, busy, error, perform, canPay, paid };
}
export function TopupDialog(props: PaymentProps) {
  const { balance, dismiss } = props;
  const { order, link, busy, error, perform, canPay, paid } = usePayment(props);
  return (
    <Modal
      title={order ? 'Payment details' : 'Add credits'}
      dismiss={dismiss}
      busy={busy}
      description={
        order
          ? PAYMENT_NAMES[order.method]
          : 'Create a payment request. You’ll confirm the payment separately.'
      }
    >
      {order ? (
        <Details
          order={order}
          link={canPay && !paid ? link : undefined}
          busy={busy}
          error={error}
          dismiss={dismiss}
          check={() => void perform(order, true)}
          recover={
            canPay &&
            !paid &&
            reopenable(order.method, props.existing?.created ?? Date.now())
              ? () => void perform(order, false)
              : undefined
          }
        />
      ) : canPay ? (
        <TopupForm
          methods={balance.methods}
          cardCents={balance.cardCents}
          send={(item) => void perform(item, false)}
          busy={busy}
          dismiss={dismiss}
          error={error}
        />
      ) : (
        <Notice text="Top-ups are paused." />
      )}
    </Modal>
  );
}
