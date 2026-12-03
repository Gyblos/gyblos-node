import { Wallet } from '@phosphor-icons/react';

import { DEVNET } from '@gyblos/config/network';

import { fundingAmount } from '../funding/model';
import { BUTTON_VARIANT } from './constants';
import { Tag } from './Tag';
import { Button } from './UI';
import type { useBuyerFunding } from './useBuyerFunding';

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
  const balance = funding?.balanceAtomic;
  return (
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
          {loading
            ? 'Checking balance…'
            : balance != null
              ? fundingAmount(balance)
              : 'Balance unavailable'}
        </span>
      </div>
      <div className="preview-method-actions">
        <Button
          variant={BUTTON_VARIANT.PRIMARY}
          disabled={!funding}
          onClick={onAddFunds}
        >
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
  );
}
