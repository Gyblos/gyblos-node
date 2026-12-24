import { useRef, useState } from 'react';

import { requestBuyerFundingRefresh } from './buyer-funding-refresh';
import { ArrowsClockwise, Wallet } from './Icons';
import {
  statusBalanceKnown,
  statusBalanceLabel,
  statusRefreshMessage,
} from './status-balance';
import { Button, InlineSpinner } from './UI';
import { useBuyerFunding } from './useBuyerFunding';
import { useCountedOnce, useOpeningWatch } from './useOpeningMoney';

export function StatusBalance({
  payer,
  buyerBusy,
  refreshStatus,
  onPayments,
  notify,
}: {
  payer?: string;
  buyerBusy: boolean;
  refreshStatus(): Promise<boolean>;
  onPayments(): void;
  notify(message: string): void;
}) {
  const observed = useBuyerFunding(payer, undefined, !!payer, {
    followRefresh: true,
    rereadOn: buyerBusy ? null : 'idle',
  });
  const [refreshing, setRefreshing] = useState(false);
  const busy = useRef(false);
  useOpeningWatch(payer, buyerBusy);
  const shown = useCountedOnce(observed.funding);
  const label = statusBalanceLabel(
    shown.funding,
    observed.loading || shown.unsure,
  );
  async function refresh() {
    if (busy.current) return;
    busy.current = true;
    setRefreshing(true);
    try {
      requestBuyerFundingRefresh();
      const [status, verified] = await Promise.all([
        refreshStatus(),
        observed.verify(),
      ]);
      notify(statusRefreshMessage(status, statusBalanceKnown(verified)));
    } finally {
      busy.current = false;
      setRefreshing(false);
    }
  }
  return (
    <>
      {payer && (
        <Button
          className="preview-status-trigger"
          aria-label={label.announce + '. Open Billing'}
          title="Available in your wallet"
          onClick={onPayments}
        >
          <Wallet size={13} aria-hidden="true" />
          <span className="preview-tabular">{label.text}</span>
        </Button>
      )}
      <Button
        className="preview-status-trigger"
        aria-label="Refresh balances and status"
        title="Refresh"
        disabled={refreshing}
        onClick={() => void refresh()}
      >
        {refreshing ? (
          <InlineSpinner />
        ) : (
          <ArrowsClockwise size={13} aria-hidden="true" />
        )}
      </Button>
    </>
  );
}
