import { ArrowsClockwise, Wallet } from '@phosphor-icons/react';
import { useState } from 'react';

import { statusBalanceLabel } from '../funding/model';
import { Button, InlineSpinner } from './UI';
import { useBuyerFunding } from './useBuyerFunding';

export function StatusBalance({
  payer,
  refreshStatus,
  onPayments,
  notify,
}: {
  payer?: string;
  refreshStatus(): Promise<void>;
  onPayments(): void;
  notify(message: string): void;
}) {
  const funding = useBuyerFunding(payer, undefined, !!payer);
  const [refreshing, setRefreshing] = useState(false);
  const label = statusBalanceLabel(funding.funding, funding.loading);
  async function refresh() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const [, balance] = await Promise.all([
        refreshStatus(),
        funding.verify(),
      ]);
      notify(
        balance?.balanceAtomic != null
          ? 'Balances and status updated'
          : 'Balance unavailable. Try again.',
      );
    } finally {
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
