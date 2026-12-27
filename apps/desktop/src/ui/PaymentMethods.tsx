import { DEVNET } from '@gyblos/config/network';

import { fundingAmount } from '../funding/model';
import { BUTTON_VARIANT } from './constants';
import { CopyButton } from './CopyButton';
import { ValueField } from './Form';
import { Wallet } from './Icons';
import { Tag } from './Tag';
import { Button } from './UI';
import type { useBuyerFunding } from './useBuyerFunding';
import { useCountedOnce } from './useOpeningMoney';
import { copyAddress } from './WalletDetails';
import { useDesktopWallet } from './WalletState';

export function WalletOverview({
  observation,
  onAddFunds,
  onDetails,
}: {
  observation: ReturnType<typeof useBuyerFunding>;
  onAddFunds(): void;
  onDetails(): void;
}) {
  const { funding, loading } = observation;
  const shown = useCountedOnce(funding);
  const balance = shown.funding?.balanceAtomic;
  const address = useDesktopWallet().address;
  return (
    <>
      <li className="preview-method-row" aria-label="USDC buyer wallet">
        <span className="ui-icon-tile" aria-hidden="true">
          <Wallet size={18} />
        </span>
        <div className="preview-method-copy">
          <span className="preview-method-name">
            <h3>USDC wallet</h3>
            <Tag dot>
              {' '}
              {funding?.network === DEVNET ? 'Devnet' : 'Buyer wallet'}{' '}
            </Tag>
          </span>
          <span className="ui-help-text">
            {loading || shown.unsure
              ? 'Checking balance…'
              : balance != null
                ? fundingAmount(balance)
                : 'Balance unavailable'}
          </span>
        </div>
        <div className="preview-method-actions">
          <Button variant={BUTTON_VARIANT.PRIMARY} onClick={onAddFunds}>
            Add funds
          </Button>
          <Button
            onClick={() => {
              observation.refresh();
              onDetails();
            }}
          >
            Details
          </Button>
        </div>
      </li>
      {address && (
        <li className="wallet-address-row">
          <span className="ui-icon-tile" aria-hidden="true" />
          <ValueField label="Wallet address" value={address}>
            <CopyButton
              key={address}
              value={address}
              label="Copy wallet address"
              writeText={copyAddress}
            />
          </ValueField>
        </li>
      )}
    </>
  );
}
