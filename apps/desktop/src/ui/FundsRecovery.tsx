import { useState } from 'react';

import { SOLANA_NETWORKS, type SolanaNetwork } from '@gyblos/config/network';

import { WALLET_STATUS } from '../wallet/model';
import { BillingChannels } from './BillingChannels';
import { FormActions } from './Form';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { SellerRecovery } from './SellerRecovery';
import { TONE } from './status-tone';
import { Button } from './UI';
import { useChannels } from './useChannels';
import { WalletBackup } from './WalletBackup';
import { WalletAccess, WalletFacts, WalletRecovery } from './WalletDetails';
import { WalletSelector } from './WalletSelector';
import { useDesktopWallet } from './WalletState';

export function FundsRecovery({
  network,
  close,
}: {
  network: SolanaNetwork;
  close: () => void;
}) {
  const [notice, setNotice] = useState('');
  const [backup, setBackup] = useState(false);
  const wallet = useDesktopWallet();
  const channels = useChannels(setNotice, true);
  const ready = wallet.status === WALLET_STATUS.READY;
  const chain = network === SOLANA_NETWORKS.MAINNET ? 'Mainnet' : 'Testnet';
  return (
    <Modal size="lg" title={'Recover funds on ' + chain} close={close}>
      <div className="ui-section">
        <p className="ui-help-text">
          Only your wallet and payment channels are available. Closing this
          window restarts Gyblos.
        </p>
        {ready ? (
          <WalletFacts address={wallet.address} />
        ) : (
          <WalletAccess recovery />
        )}
        <WalletSelector />
        <WalletRecovery ready={ready} onBackup={() => setBackup(true)} />
        {backup && (
          <Modal title="Back up wallet" close={() => setBackup(false)}>
            <WalletBackup />
          </Modal>
        )}
        {notice && <Notice tone={TONE.INFO}>{notice}</Notice>}
        {channels.failed && (
          <Notice tone={TONE.WARNING}>
            Could not load channels. Check the network and unlock your wallet.
          </Notice>
        )}
        {channels.list && (
          <BillingChannels
            channels={channels}
            onAddFunds={() =>
              setNotice(
                'Send SOL to the paying wallet on ' +
                  chain +
                  ' to cover network fees.',
              )
            }
          />
        )}
        <SellerRecovery
          payer={ready && wallet.address ? wallet.address : undefined}
        />
        <FormActions>
          <Button onClick={close}>Back to sign-in</Button>
        </FormActions>
      </div>
    </Modal>
  );
}
