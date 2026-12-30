import { useRef, useState } from 'react';

import type { DesktopChannelList } from '../channels-model';
import { usdcDigits } from '../funding/model';
import { MONEY_COPY } from '../money-copy';
import { ActionButton } from './ActionButton';
import { requestBuyerFundingRefresh } from './buyer-funding-refresh';
import { channelsOverviewView } from './channel-rows';
import { BUTTON_VARIANT } from './constants';
import { ArrowsClockwise, Plus } from './Icons';
import type { Tab } from './PaymentTabs';
import { spendingBySource } from './SpendingLimits';
import { spentFigure } from './spent-detail';
import {
  availableDetail,
  statusBalanceDigits,
  statusBalanceKnown,
  statusRefreshMessage,
} from './status-balance';
import { Button, StatCard, StatGrid } from './UI';
import type { useBuyerFunding } from './useBuyerFunding';
import { useCountedOnce } from './useOpeningMoney';
import { useUsdcApiKeys } from './useUsdcApiKeys';
import type { X402View } from './useX402';

type Observation = ReturnType<typeof useBuyerFunding>;
type Channels = { list: DesktopChannelList | null; failed: boolean };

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
  const spent = buyer && spendingBySource(buyer.state, keys);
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
            <Plus size={16} aria-hidden="true" />
            Add funds
          </Button>
        </span>
      </div>
      <BalanceCards
        observation={observation}
        channels={channels}
        spent={
          buyer && spent
            ? spentFigure({
                total: spent.total,
                keySpent: spent.keySpent,
                since: performance.timeOrigin,
                settled: buyer.settled,
                buyer: buyer.state,
                keys,
              })
            : { atomic: null, detail: MONEY_COPY.spent }
        }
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
  spent: { atomic: bigint | null; detail: string };
}) {
  const { funding, unsure } = useCountedOnce(observation.funding);
  const available = statusBalanceDigits(funding);
  const held = channelsOverviewView(
    channels.list,
    channels.failed,
    observation.funding,
  );
  return (
    <StatGrid>
      <StatCard
        label="Available USDC"
        help="USDC in your wallet that is not held in a channel. New channels are paid from here."
        value={available}
        detail={availableDetail(funding, observation.loading || unsure)}
      />
      <StatCard
        label="USDC in open channels"
        help="Deposits held for sellers you are using. What you do not use comes back when the channel closes."
        value={held.held}
        detail={held.detail}
      />
      <StatCard
        label="Spent USDC"
        help="USDC paid in the current chat session and by API keys. Free models cost nothing."
        value={spent.atomic === null ? null : usdcDigits(String(spent.atomic))}
        detail={spent.detail}
      />
    </StatGrid>
  );
}

export function ChannelsSummary({
  channels,
  observation: { funding },
  onTab,
}: {
  channels: Channels;
  observation: Observation;
  onTab(tab: Tab): void;
}) {
  return (
    <section className="ui-section" aria-label="Channels summary">
      <div className="preview-settings-rows">
        <div>
          <span>
            Open channels
            <small className="ui-help-text">
              {
                channelsOverviewView(channels.list, channels.failed, funding)
                  .row
              }
            </small>
          </span>
          <Button onClick={() => onTab('channels')}>View channels</Button>
        </div>
      </div>
    </section>
  );
}
