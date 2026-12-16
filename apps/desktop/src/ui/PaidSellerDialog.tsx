import { useEffect, useRef, useState } from 'react';

import {
  BATCH_SESSION_DEFAULTS,
  BUYER_SESSION_DEFAULT_POLICY,
} from '@gyblos/config/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  autoFundingAvailable,
  autoFundingNotice,
  depositShortfall,
  fundingAmount,
  pinnedFundingNotice,
  type BuyerFunding,
} from '../funding/model';
import { X402_ACTION } from '../x402-model';
import { WalletBalanceNotice } from './BuyerFunding';
import { BUTTON_VARIANT } from './constants';
import { Modal } from './Modal';
import type { CatalogModel } from './model-types';
import {
  PAID_PICK_STEP,
  paidPickFunded,
  paidPickMaximum,
  paidPickShortfall,
  paidPickStep,
} from './paid-pick';
import { ChannelReviewDetails } from './SellerChannelReview';
import { Button } from './UI';
import { useBuyerFunding } from './useBuyerFunding';
import type { X402View } from './useX402';

interface SellerDialogProps {
  model: CatalogModel;
  buyer: X402View;
  close(): void;
  confirm(policyId: string): void;
}
export function PaidSellerDialog(
  props: SellerDialogProps & { addFunds(): void },
) {
  const policy = props.buyer.state.policy;
  const configured = !!policy?.depositAtomic && !!policy.lifetimeMs;
  const check = useBuyerFunding(policy?.payer, props.model.offerId, configured);
  const { funding, loading, refresh } = check;
  if (
    paidPickStep({ configured, maxAtomic: policy?.maxAtomic ?? '0' }) ===
    PAID_PICK_STEP.CONFIGURE
  )
    return (
      <SavePaidTerms
        policy={policy}
        buyer={props.buyer}
        close={props.close}
        saved={refresh}
      />
    );
  if (!policy) return null;
  if (
    funding?.channelBlocker &&
    funding.channelBlocker !== SESSION_CODES.REPLACEMENT_REQUIRED
  )
    return (
      <ChannelReviewDetails
        model={props.model}
        policy={policy}
        funding={funding}
        checking={loading}
        refresh={refresh}
        close={props.close}
        backLabel="Back"
      />
    );
  const remaining = funding?.channelRemainingAtomic;
  if (
    paidPickStep({
      configured,
      maxAtomic: policy.maxAtomic,
      poolLimited: funding?.poolLimited,
      channelRemainingAtomic: remaining,
    }) === PAID_PICK_STEP.LIMIT
  )
    return (
      <MinimumDepositNotice
        close={props.close}
        deposit={policy.depositAtomic}
      />
    );
  if (remaining === '0' && !funding?.renewalDepositAtomic)
    return <UsedChannelNotice close={props.close} refresh={refresh} />;
  const available = autoFundingAvailable(policy, [funding ?? null]);
  if (paidPickFunded(available))
    return <FundedPick {...props} funding={funding} policy={policy} />;
  if (available === null)
    return (
      <WalletBalanceNotice
        close={props.close}
        loading={loading}
        refresh={refresh}
      />
    );
  const shortfall = paidPickShortfall(funding, policy.depositAtomic);
  if (available === false && shortfall)
    return (
      <InsufficientBalanceNotice
        {...shortfall}
        close={props.close}
        addFunds={props.addFunds}
      />
    );
  return (
    <FundingNotice message={autoFundingNotice(available)} close={props.close} />
  );
}

function FundedPick(
  props: SellerDialogProps & {
    funding: BuyerFunding | null;
    policy: NonNullable<X402View['state']['policy']>;
  },
) {
  const notice = pinnedFundingNotice(
    props.funding,
    props.policy,
    props.buyer.state.channels,
  );
  if (notice) return <FundingNotice message={notice} close={props.close} />;
  return (
    <PaidPickReady policyId={props.policy.policyId} confirm={props.confirm} />
  );
}

function FundingNotice({ message, close }: { message: string; close(): void }) {
  return (
    <Modal title="Channel funds" close={close}>
      <p>{message}</p>
    </Modal>
  );
}

function InsufficientBalanceNotice({
  balance,
  missing,
  close,
  addFunds,
}: {
  balance: string;
  missing: string;
  close(): void;
  addFunds(): void;
}) {
  return (
    <Modal title="Insufficient balance" close={close}>
      <div className="ui-form">
        <p>
          Your balance is {fundingAmount(balance)}. Add {fundingAmount(missing)}{' '}
          to open a channel with this seller.
        </p>
        <Button variant={BUTTON_VARIANT.PRIMARY} onClick={addFunds}>
          Add funds
        </Button>
      </div>
    </Modal>
  );
}

function SavePaidTerms({
  policy,
  buyer,
  close,
  saved,
}: {
  policy: X402View['state']['policy'];
  buyer: X402View;
  close(): void;
  saved(): void;
}) {
  const [error, setError] = useState('');
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !policy) return;
    started.current = true;
    void buyer
      .run({
        action: X402_ACTION.CONFIGURE_PAID,
        maxAtomic: paidPickMaximum(
          policy.maxAtomic,
          policy.depositAtomic ?? BUYER_SESSION_DEFAULT_POLICY.depositAtomic,
        ),
        policyId: policy.policyId,
      })
      .then(
        (result) => {
          if (!result?.policy || result.error)
            setError(
              result?.error ?? 'Could not save the paid settings. Try again.',
            );
          else saved();
        },
        () => setError('Could not save the paid settings. Try again.'),
      );
  }, [buyer, policy, saved]);
  if (!policy)
    return (
      <Modal title="Paid model" close={close}>
        <p>Connect the local buyer in Billing to use a paid seller.</p>
      </Modal>
    );
  return (
    <Modal title="Paid model" close={close}>
      <div className="ui-form">
        <p role={error ? 'alert' : 'status'}>
          {error || 'Saving the payment channel settings…'}
        </p>
        {error && <Button onClick={close}>Close</Button>}
      </div>
    </Modal>
  );
}

function PaidPickReady({
  policyId,
  confirm,
}: {
  policyId: string;
  confirm(policyId: string): void;
}) {
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    confirm(policyId);
  }, [confirm, policyId]);
  return null;
}

function MinimumDepositNotice({
  close,
  deposit,
}: {
  close: () => void;
  deposit?: string;
}) {
  return (
    <Modal title="Channel spending limit reached" close={close}>
      <p>
        This seller can't take a new channel with a deposit of{' '}
        {fundingAmount(deposit ?? BATCH_SESSION_DEFAULTS.minDepositAtomic)}:
        your continue limit or this seller's last channel leaves no room for it.
        Raise the continue limit in Settings → Payment channels, or choose
        another seller.
      </p>
    </Modal>
  );
}

function UsedChannelNotice({
  close,
  refresh,
}: {
  close(): void;
  refresh(): void;
}) {
  return (
    <Modal title="Channel balance used" close={close}>
      <div className="ui-form">
        <p>
          This channel has used its deposit. Review its settlement in Billing or
          check its balance again.
        </p>
        <Button onClick={refresh}>Refresh balance</Button>
      </div>
    </Modal>
  );
}
