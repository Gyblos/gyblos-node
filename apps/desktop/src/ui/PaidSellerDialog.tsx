import { useEffect, useRef, useState } from 'react';

import { BUYER_SESSION_DEFAULT_POLICY } from '@gyblos/config/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  autoFundingAvailable,
  autoFundingNotice,
  channelCovered,
  depositShortfall,
  fundedByIdle,
  fundingAmount,
  pinnedFundingNotice,
  welcomeCovered,
  type BuyerFunding,
} from '../funding/model';
import { X402_ACTION } from '../x402-model';
import { WalletBalanceNotice } from './BuyerFunding';
import { PoolNoticeStep } from './ChannelLimitNotice';
import { BUTTON_VARIANT } from './constants';
import { Modal } from './Modal';
import type { CatalogModel } from './model-types';
import {
  PAID_PICK_STEP,
  paidPickFunded,
  paidPickMaximum,
  paidPickShortfall,
  paidPickStep,
  paidPickWaitsForQuestion,
} from './paid-pick';
import { belowAnswerLimit, PICK_ACTION, PICK_NOTICE } from './pick-notice';
import { PickNotice } from './PickNotice';
import { ChannelReviewDetails } from './SellerChannelReview';
import { Button } from './UI';
import { useBuyerFunding } from './useBuyerFunding';
import { useOpenChannels } from './useOpenChannels';
import type { X402View } from './useX402';

interface SellerDialogProps {
  model: CatalogModel;
  buyer: X402View;
  close(): void;
  confirm(policyId: string): void;
  review(): void;
}
interface PaidPickProps extends Omit<SellerDialogProps, 'confirm'> {
  addFunds(): void;
  chooseAnother(): void;
  confirm(policyId: string, waits: boolean): void;
}
function usePaidPick(picked: PaidPickProps) {
  const policy = picked.buyer.state.policy;
  const configured = !!policy?.depositAtomic && !!policy.lifetimeMs;
  const check = useBuyerFunding(
    policy?.payer,
    picked.model.offerId,
    configured,
  );
  const props = {
    ...picked,
    confirm: (policyId: string) =>
      picked.confirm(
        policyId,
        paidPickWaitsForQuestion(check.funding, policy?.depositAtomic),
      ),
  };
  return { props, policy, configured, check };
}
export function PaidSellerDialog(picked: PaidPickProps) {
  const { props, policy, configured, check } = usePaidPick(picked);
  const { loading, refresh } = check;
  const funding = check.funding && fundedByIdle(check.funding);
  const pool = useOpenChannels(true, loading);
  const terms = { configured, maxAtomic: policy?.maxAtomic ?? '0' };
  if (paidPickStep(terms) === PAID_PICK_STEP.CONFIGURE)
    return (
      <SavePaidTerms
        policy={policy}
        buyer={props.buyer}
        close={props.close}
        saved={refresh}
      />
    );
  if (!policy) return null;
  if (!loading && funding?.payer === policy.payer && welcomeCovered(funding))
    return <PaidPickReady policyId={policy.policyId} confirm={props.confirm} />;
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
  const step = paidPickStep({
    ...terms,
    poolLimited: funding?.poolLimited,
    opening: pool.opening,
    covered: funding ? channelCovered(funding) : false,
  });
  if (step === PAID_PICK_STEP.OPENING || step === PAID_PICK_STEP.LIMIT)
    return (
      <PoolNoticeStep
        props={props}
        policy={policy}
        funding={funding}
        pool={pool}
        loading={loading}
        refresh={refresh}
      />
    );
  if (funding?.channelRemainingAtomic === '0' && !funding?.renewalDepositAtomic)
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
  const shortfall = paidPickShortfall(check.funding, policy.depositAtomic);
  if (available === false && shortfall)
    return (
      <InsufficientBalanceNotice
        {...shortfall}
        close={props.close}
        addFunds={props.addFunds}
      />
    );
  return (
    <UncoveredPick
      message={autoFundingNotice(available)}
      belowLimit={belowAnswerLimit(funding, policy.maxAtomic)}
      {...props}
    />
  );
}

function UncoveredPick({
  message,
  belowLimit,
  close,
  review,
  chooseAnother,
}: Pick<PaidPickProps, 'close' | 'review' | 'chooseAnother'> & {
  message: string;
  belowLimit: boolean;
}) {
  if (!belowLimit) return <FundingNotice message={message} close={close} />;
  return (
    <PickNotice
      kind={PICK_NOTICE.LIMIT}
      close={close}
      run={(action) =>
        action === PICK_ACTION.BILLING ? review() : chooseAnother()
      }
    />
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
