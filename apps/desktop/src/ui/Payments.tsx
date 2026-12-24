import { useState } from 'react';

import { BillingBalance, ChannelsSummary } from './BillingBalance';
import { BillingChannels } from './BillingChannels';
import { channelMoneyKey } from './channel-rows';
import type { ChatController } from './chat-controller';
import { Modal } from './Modal';
import { PaidModels } from './PaidModels';
import { WalletOverview } from './PaymentMethods';
import { TabBar, type Tab } from './PaymentTabs';
import { SellerRecovery } from './SellerRecovery';
import { SpendingHistory } from './SpendingHistory';
import { SpendingLimits } from './SpendingLimits';
import { PagePanel } from './UI';
import { useBuyerFunding } from './useBuyerFunding';
import { useChannels } from './useChannels';
import type { X402View } from './useX402';
import { WalletDetails } from './WalletDetails';
import { BillingCredit } from './WelcomeCredit';

type Props = {
  initialTab?: Tab;
  chat: ChatController;
  onOpenChat(id: string): void;
  x402?: X402View;
  onChat(): void;
  onSettings(): void;
  onConnections(): void;
  onBackup(): void;
  onAddFunds(): void;
  notify(message: string): void;
};
const channelTab = (tab: Tab) => tab === 'overview' || tab === 'channels';

export function Payments(props: Props) {
  const [tab, setTab] = useState<Tab>(props.initialTab ?? 'overview');
  const [walletOpen, setWalletOpen] = useState(false);
  const channels = useChannels(props.notify, channelTab(tab), props.x402);
  const observation = useBuyerFunding(
    props.x402?.state.policy?.payer,
    undefined,
    tab === 'overview' || walletOpen,
    { followRefresh: true, rereadOn: channelMoneyKey(channels.list) },
  );
  return (
    <PagePanel>
      <TabBar tab={tab} onTab={setTab} />
      <div
        className="preview-tab-panel"
        role="tabpanel"
        id="preview-tab-panel"
        aria-labelledby={'preview-tab-' + tab}
      >
        {tab === 'limits' && props.x402 && (
          <SpendingLimits
            manage={props.onConnections}
            buyer={props.x402}
            onChat={props.onChat}
            onSettings={props.onSettings}
          />
        )}
        {tab === 'overview' && (
          <>
            <BillingBalance
              buyer={props.x402}
              observation={observation}
              channels={channels}
              notify={props.notify}
              onAddFunds={props.onAddFunds}
            />
            <BillingCredit />
            <PaidModels
              key={props.x402?.state.policy?.policyId}
              buyer={props.x402}
              channels={channels.list}
              notify={props.notify}
            />
            <ChannelsSummary channels={channels} onTab={setTab} />
            <section className="ui-section" aria-label="Payment methods">
              <div className="ui-section-title">
                <h2>Payment methods</h2>
              </div>
              <ul className="preview-method-list">
                <WalletOverview
                  observation={observation}
                  onAddFunds={props.onAddFunds}
                  onDetails={() => setWalletOpen(true)}
                />
              </ul>
            </section>
            <SellerRecovery payer={props.x402?.state.policy?.payer} />
          </>
        )}
        {tab === 'channels' && (
          <BillingChannels {...props} buyer={props.x402} channels={channels} />
        )}
        {tab === 'history' && (
          <SpendingHistory
            buyer={props.x402}
            chat={props.chat}
            onChat={props.onOpenChat}
          />
        )}
      </div>
      {walletOpen && (
        <PaymentWallet
          observation={observation}
          props={props}
          close={() => setWalletOpen(false)}
        />
      )}
    </PagePanel>
  );
}

function PaymentWallet({
  props,
  close,
  observation,
}: {
  props: Props;
  close(): void;
  observation: ReturnType<typeof useBuyerFunding>;
}) {
  return (
    <Modal title="Wallet details" size="lg" close={close}>
      <WalletDetails
        observation={observation}
        depositAtomic={props.x402?.state.policy?.depositAtomic}
        onBackup={() => {
          close();
          props.onBackup();
        }}
        onAddFunds={() => {
          close();
          props.onAddFunds();
        }}
      />
    </Modal>
  );
}
