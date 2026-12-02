// Shows the payer used by the local buyer for channel deposits.
import { useId, useState } from 'react';

import { DEVNET, SOLANA_NETWORKS } from '@gyblos/config/network';
import { MAINNET_PILOT_MAX_USDC_ATOMIC } from '@gyblos/core/constants';
import { atomicToUsdc } from '@gyblos/node/node-config-price';

import type { BuyerFunding } from '../funding/model';
import { NETWORK_LABELS } from '../network-model';
import { pilotFunding } from '../pilot-funding';
import { fundingAllowed } from '../wallet/model';
import { BUTTON_VARIANT } from './constants';
import { CopyField } from './Form';
import { Facts, Pair } from './Management';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { TONE } from './status-tone';
import { Button } from './UI';
import { useBuyerFunding } from './useBuyerFunding';
import { useDesktopNetwork } from './useDesktopNetwork';
import { useDesktopWallet } from './WalletState';

export function BuyerFundingAddress({ funding }: { funding: BuyerFunding }) {
  const addressId = useId();
  const [notice, setNotice] = useState('');
  async function copy() {
    const copied = await window.desktopFunding
      ?.copyAddress(funding.payer)
      .catch(() => false);
    setNotice(
      copied ? 'Address copied.' : 'Could not copy the current buyer address.',
    );
  }
  return (
    <>
      <CopyField
        id={addressId}
        label="Buyer wallet address"
        value={funding.payer}
        actionLabel="Copy address"
        onCopy={() => void copy()}
      />
      <span className="sr-only" role="status">
        {notice}
      </span>
    </>
  );
}

export function AddBuyerFunds({ payer }: { payer?: string }) {
  const { funding, loading, refresh } = useBuyerFunding(payer);
  const wallet = useDesktopWallet();
  const { network } = useDesktopNetwork();
  const [error, setError] = useState('');
  if (!funding)
    return (
      <div className="ui-form">
        <p>
          {loading ? 'Checking the buyer wallet…' : 'Buyer wallet unavailable.'}
        </p>
        <Button disabled={loading} onClick={refresh}>
          Refresh
        </Button>
      </div>
    );
  if (!fundingAllowed(wallet, funding.payer))
    return (
      <div className="ui-form">
        <p>
          Back up your wallet before adding funds. In Usage &amp; payments, open
          Details, unlock the wallet, then save and verify its backup. Only that
          backup can recover these funds.
        </p>
      </div>
    );
  if (network === SOLANA_NETWORKS.MAINNET)
    return <MainnetFunds funding={funding} />;
  const devnet = funding.network === DEVNET && funding.faucetAvailable;
  return (
    <div className="ui-form">
      <p>
        {devnet
          ? 'Copy your buyer wallet address, then select USDC and Solana Devnet at the Circle faucet.'
          : 'Check the network before sending USDC to this address.'}
      </p>
      <BuyerFundingAddress funding={funding} />
      {devnet && (
        <Button
          variant={BUTTON_VARIANT.PRIMARY}
          onClick={() => {
            void window.desktopFunding
              ?.openFaucet(funding.payer)
              .then((ok) =>
                setError(ok ? '' : 'Could not open the devnet faucet.'),
              )
              .catch(() => setError('Could not open the devnet faucet.'));
          }}
        >
          Open Circle faucet ↗
        </Button>
      )}
      {error && <p role="alert">{error}</p>}
      <small>The seller pays the channel transaction fees in SOL.</small>
    </div>
  );
}

export function AddFundsDialog({
  payer,
  description,
  close,
}: {
  payer?: string;
  description?: string;
  close(): void;
}) {
  const { network } = useDesktopNetwork();
  return (
    <Modal
      title={'Add funds · ' + NETWORK_LABELS[network]}
      description={description}
      close={close}
    >
      <AddBuyerFunds payer={payer} />
    </Modal>
  );
}

function MainnetFunds({ funding }: { funding: BuyerFunding }) {
  const pilot =
    funding.balanceAtomic === null ? null : pilotFunding(funding.balanceAtomic);
  const missing = pilot !== null && pilot.missingAtomic !== '0';
  return (
    <div className="ui-form">
      <p className="ui-help-text">
        Send real USDC on Solana to your buyer wallet. Other tokens or networks
        cannot be recovered.
      </p>
      <BuyerFundingAddress funding={funding} />
      <Facts compact>
        <Pair
          label="Wallet balance"
          value={
            funding.balanceAtomic === null
              ? 'Unavailable'
              : fundingAmount(funding.balanceAtomic)
          }
        />
        <Pair
          label="Each seller channel"
          value={'Up to ' + fundingAmount(MAINNET_PILOT_MAX_USDC_ATOMIC)}
        />
        <Pair
          label="Still needed"
          value={
            pilot === null
              ? 'Unavailable'
              : missing
                ? fundingAmount(pilot.missingAtomic)
                : 'Nothing'
          }
        />
      </Facts>
      {pilot && (
        <Notice tone={missing ? TONE.WARNING : TONE.SUCCESS}>
          {missing
            ? 'Add ' +
              fundingAmount(pilot.missingAtomic) +
              ' to pay a seller. During the pilot each seller channel holds up to ' +
              fundingAmount(pilot.capAtomic) +
              '.'
            : 'Enough for ' +
              (pilot.channels === 1
                ? 'one seller channel'
                : pilot.channels + ' seller channels') +
              '. Unspent USDC returns to this wallet when a channel closes.'}
        </Notice>
      )}
    </div>
  );
}

export function fundingAmount(atomic: string) {
  return atomicToUsdc(BigInt(atomic)) + ' USDC';
}

export function WalletBalanceNotice({
  close,
  loading,
  refresh,
}: {
  close(): void;
  loading: boolean;
  refresh(): void;
}) {
  return (
    <Modal title="Buyer wallet balance" close={close}>
      <div className="ui-form">
        <p role="status">
          {loading
            ? 'Checking available USDC…'
            : 'Could not check the buyer wallet balance.'}
        </p>
        <Button disabled={loading} onClick={refresh}>
          Refresh balance
        </Button>
      </div>
    </Modal>
  );
}
