import { useState, type ReactNode } from 'react';

import { PAYMENT_METHOD, type PaymentMethod } from '../constants';
import type { ChatController } from './chat-controller';
import { Modal } from './Modal';
import { WalletOverview } from './PaymentMethods';
import { TabBar, type Tab } from './PaymentTabs';
import { SellerRecovery } from './SellerRecovery';
import { SpendingHistory } from './SpendingHistory';
import { SpendingLimits } from './SpendingLimits';
import { SpendingOverview } from './SpendingOverview';
import { PagePanel } from './UI';
import { useBuyerFunding } from './useBuyerFunding';
import type { X402View } from './useX402';
import { WalletDetails } from './WalletDetails';

type Props = {
  initialTab?: Tab;
  usage: ReactNode;
  chat: ChatController;
  onOpenChat(id: string): void;
  x402?: X402View;
  onChat(): void;
  onConnections(): void;
  onBackup(): void;
  onAddFunds(): void;
  onPaymentMethod(method: PaymentMethod): boolean;
};
export function Payments(props: Props) {
  const [tab, setTab] = useState<Tab>(props.initialTab ?? 'overview');
  const [walletOpen, setWalletOpen] = useState(false);
  const observation = useBuyerFunding(
    props.x402?.state.policy?.payer,
    undefined,
    tab === 'overview' || walletOpen,
  );
  function openUsdc(destination: () => void) {
    if (props.onPaymentMethod(PAYMENT_METHOD.USDC)) destination();
  }
  return (
    <PagePanel>
      <TabBar tab={tab} onTab={setTab} />
      <div
        className="preview-tab-panel"
        role="tabpanel"
        id="preview-tab-panel"
        aria-labelledby={'preview-tab-' + tab}
      >
        {tab === 'activity' && props.usage}
        {tab === 'limits' && props.x402 && (
          <SpendingLimits
            manage={() => openUsdc(props.onConnections)}
            buyer={props.x402}
            onChat={() => openUsdc(props.onChat)}
          />
        )}
        {tab === 'overview' && (
          <>
            <SpendingOverview
              buyer={props.x402}
              onLimits={() => setTab('limits')}
            />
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
