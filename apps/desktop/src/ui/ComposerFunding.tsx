import { Wallet } from '@phosphor-icons/react';

import { fundingAmount, type BuyerFunding } from '../funding/model';
import { NETWORK_LABELS } from '../network-model';
import { recordNetwork } from '../network/model';
import { x402Amount } from '../x402-model';
import { InlineSpinner } from './UI';
import type { X402View } from './useX402';

export function ComposerFunding({
  buyer,
  balanceStatus,
  checking,
  funding,
}: {
  buyer: X402View;
  balanceStatus: string;
  checking: boolean;
  funding: BuyerFunding | null;
}) {
  const { policy, summary, error } = buyer.state;
  const network = funding && NETWORK_LABELS[recordNetwork(funding.network)];
  const matchingBudget =
    !!policy && summary.policy?.policyId === policy.policyId;
  return (
    <div className="pk-composer-tab">
      {network && (
        <span className="pk-tab-item" data-network={network.toLowerCase()}>
          <span className="pk-dot" aria-hidden="true" />
          {network}
        </span>
      )}
      <span className="pk-tab-item" aria-live="polite" aria-busy={checking}>
        <Wallet size={14} aria-hidden="true" />
        {checking ? (
          <>
            <InlineSpinner />
            Checking balance…
          </>
        ) : funding?.balanceAtomic == null ? (
          'Balance · ' + balanceStatus
        ) : (
          <>
            <span className="sr-only">Balance · last checked · </span>
            {fundingAmount(funding.balanceAtomic)}
          </>
        )}
      </span>
      <span className="pk-tab-item pk-tab-limit">
        {matchingBudget &&
        !error &&
        summary.available &&
        summary.active &&
        !summary.blocked
          ? 'Chat limit · ' + x402Amount(summary.limitAtomic, policy)
          : summary.blocked || (summary.active && !matchingBudget)
            ? 'Review payment'
            : 'Chat limit unavailable'}
      </span>
    </div>
  );
}
