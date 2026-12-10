import { ArrowsClockwise, Receipt, Vault, Wallet } from '@phosphor-icons/react';
import { useRef, useState } from 'react';

import { atomicToUsdc } from '@gyblos/node/node-config-price';

import { ActionButton } from './ActionButton';
import { requestBuyerFundingRefresh } from './buyer-funding-refresh';
import { BUTTON_VARIANT } from './constants';
import { spendingBySource } from './SpendingLimits';
import {
  statusBalanceKnown,
  statusBalanceLabel,
  statusRefreshMessage,
} from './status-balance';
import { Button, StatCard, StatGrid } from './UI';
import type { useBuyerFunding } from './useBuyerFunding';
import { useUsdcApiKeys } from './useUsdcApiKeys';
import type { X402View } from './useX402';

type Observation = ReturnType<typeof useBuyerFunding>;

export function BillingBalance({
  buyer,
  observation,
  notify,
  onAddFunds,
}: {
  buyer?: X402View;
  observation: Observation;
  notify(message: string): void;
  onAddFunds(): void;
}) {
  const { state: keys } = useUsdcApiKeys();
  const spent = buyer ? spendingBySource(buyer.state, keys).total : null;
  const { refreshing, refresh } = useBalanceRefresh(buyer, observation, notify);
  return (
    <section className="ui-section preview-spending" aria-label="Balance">
      <div className="ui-section-title">
        <h2>Balance</h2>
        <span className="ui-section-actions">
          <ActionButton
            icon={<ArrowsClockwise size={16} />}
            label="Refresh"
            disabled={refreshing}
            onClick={() => void refresh()}
          />
          <Button variant={BUTTON_VARIANT.PRIMARY} onClick={onAddFunds}>
            Add funds
          </Button>
        </span>
      </div>
      <BalanceCards observation={observation} spent={spent} />
    </section>
  );
}
function useBalanceRefresh(
  buyer: X402View | undefined,
  observation: Observation,
  notify: (message: string) => void,
) {
  const [refreshing, setRefreshing] = useState(false);
  const busy = useRef(false);
  async function refresh() {
    if (busy.current) return;
    busy.current = true;
    setRefreshing(true);
    try {
      requestBuyerFundingRefresh();
      const [status, verified] = await Promise.all([
        buyer ? buyer.refresh() : Promise.resolve(true),
        observation.verify(),
      ]);
      notify(statusRefreshMessage(status, statusBalanceKnown(verified)));
    } finally {
      busy.current = false;
      setRefreshing(false);
    }
  }
  return { refreshing, refresh };
}
function BalanceCards({
  observation,
  spent,
}: {
  observation: Observation;
  spent: bigint | null;
}) {
  const { funding, loading } = observation;
  const known = statusBalanceKnown(funding);
  return (
    <StatGrid>
      <StatCard
        label="Available"
        help="USDC in your wallet. The status bar shows the same amount."
        value={known ? statusBalanceLabel(funding, loading).text : null}
        detail={
          loading
            ? 'Checking balance…'
            : known
              ? 'Ready to use'
              : 'Balance unavailable'
        }
        icon={Wallet}
      />
      <StatCard
        label="In open channels"
        help="USDC held for sellers in open channels. This app cannot list open channels yet, so no amount is shown."
        value={null}
        detail="Not available yet"
        icon={Vault}
      />
      <StatCard
        label="Spent"
        help="USDC paid in the current chat session and by API keys. Free models cost nothing."
        value={spent === null ? null : atomicToUsdc(spent) + ' USDC'}
        detail="Current chat session and API keys"
        icon={Receipt}
      />
    </StatGrid>
  );
}
