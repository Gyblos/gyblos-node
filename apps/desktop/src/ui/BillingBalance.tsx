import { ArrowsClockwise, Receipt, Vault, Wallet } from '@phosphor-icons/react';
import { useRef, useState } from 'react';

import type { DesktopChannelList } from '../channels-model';
import { usdcDigits } from '../funding/model';
import { ActionButton } from './ActionButton';
import { requestBuyerFundingRefresh } from './buyer-funding-refresh';
import { channelHoldings, channelsOverview } from './channel-rows';
import { BUTTON_VARIANT } from './constants';
import type { Tab } from './PaymentTabs';
import { spendingBySource } from './SpendingLimits';
import {
  statusBalanceDigits,
  statusBalanceKnown,
  statusRefreshMessage,
} from './status-balance';
import { Button, StatCard, StatGrid } from './UI';
import type { useBuyerFunding } from './useBuyerFunding';
import { useUsdcApiKeys } from './useUsdcApiKeys';
import type { X402View } from './useX402';

type Observation = ReturnType<typeof useBuyerFunding>;
type Channels = DesktopChannelList | null;

export function BillingBalance({
  buyer,
  observation,
  channels,
  notify,
  onAddFunds,
}: {
  buyer?: X402View;
  observation: Observation;
  channels: Channels;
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
      <BalanceCards
        observation={observation}
        channels={channels}
        spent={spent}
      />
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
  channels,
  spent,
}: {
  observation: Observation;
  channels: Channels;
  spent: bigint | null;
}) {
  const { funding, loading } = observation;
  const available = statusBalanceDigits(funding);
  const holdings = channels && channelHoldings(channels.channels);
  return (
    <StatGrid>
      <StatCard
        label="Available · USDC"
        help="USDC in your wallet that is not held in a channel. New channels are paid from here."
        value={available}
        detail={
          loading
            ? 'Checking balance…'
            : available !== null
              ? 'Ready to use'
              : 'Balance unavailable'
        }
        icon={Wallet}
      />
      <StatCard
        label="In open channels · USDC"
        help="Deposits held for sellers you are using. What you do not use comes back when the channel closes."
        value={holdings ? holdings.held : null}
        detail={holdings ? holdings.channels : 'Checking channels…'}
        icon={Vault}
      />
      <StatCard
        label="Spent · USDC"
        help="USDC paid in the current chat session and by API keys. Free models cost nothing."
        value={spent === null ? null : usdcDigits(String(spent))}
        detail="Current chat session and API keys"
        icon={Receipt}
      />
    </StatGrid>
  );
}

export function ChannelsSummary({
  channels,
  onTab,
}: {
  channels: Channels;
  onTab(tab: Tab): void;
}) {
  return (
    <section className="ui-section" aria-label="Channels summary">
      <div className="preview-settings-rows">
        <div>
          <span>
            Open channels
            <small className="ui-help-text">
              {channels
                ? channelsOverview(channels.channels)
                : 'Checking channels…'}
            </small>
          </span>
          <Button onClick={() => onTab('channels')}>View channels</Button>
        </div>
      </div>
    </section>
  );
}
