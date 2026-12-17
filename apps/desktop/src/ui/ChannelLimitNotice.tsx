import { useState } from 'react';

import { BUYER_SESSION_DEFAULT_POLICY } from '@gyblos/config/batch-session';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';

import {
  channelDepositAtomic,
  usdcDigits,
  type BuyerFunding,
} from '../funding/model';
import { X402_ACTION } from '../x402-model';
import { AmountEditor } from './AmountEditor';
import { BUTTON_VARIANT } from './constants';
import { DetailSummary } from './DetailSummary';
import { FormActions } from './Form';
import { Modal } from './Modal';
import { Notice } from './Notice';
import {
  channelLimitAmountError,
  channelLimitView,
  POOL_NOTICE,
  poolNotice,
} from './paid-pick';
import { TONE } from './status-tone';
import { Button } from './UI';
import type { useOpenChannels } from './useOpenChannels';
import type { X402View } from './useX402';

const usdc = (atomic: string) => usdcDigits(atomic) + ' USDC';

const WAIT_COPY = {
  [POOL_NOTICE.OPENING]: {
    title: 'A channel is still opening',
    message:
      'A previous channel is still opening. A new channel can open when it is ready.',
  },
  [POOL_NOTICE.PENDING]: {
    title: 'An earlier request is not finished',
    message:
      'A new channel can open when the earlier request is confirmed. If this stays, review it in Billing.',
  },
  [POOL_NOTICE.NEUTRAL]: {
    title: "A new channel can't open yet",
    message:
      'The pool did not say why. Check again, or review your channels in Billing.',
  },
} as const;

export function PoolNoticeStep({
  props,
  policy,
  funding,
  pool,
  loading,
  refresh,
}: {
  props: {
    buyer: X402View;
    close(): void;
    review(): void;
    confirm(policyId: string): void;
  };
  policy: NonNullable<X402View['state']['policy']>;
  funding: BuyerFunding | null;
  pool: ReturnType<typeof useOpenChannels>;
  loading: boolean;
  refresh(): void;
}) {
  const limitAtomic =
    props.buyer.state.channels?.continueBudgetAtomic ??
    policy.renewalBudgetAtomic;
  const depositAtomic =
    policy.depositAtomic ?? BUYER_SESSION_DEFAULT_POLICY.depositAtomic;
  const committedAtomic = funding?.poolCommittedAtomic;
  const notice = poolNotice({
    refusal: funding?.poolRefusal,
    opening: pool.opening,
    limitAtomic,
    committedAtomic,
    depositAtomic,
  });
  if (notice.kind === POOL_NOTICE.LIMIT && limitAtomic && committedAtomic)
    return (
      <ChannelLimitDialog
        buyer={props.buyer}
        policyId={policy.policyId}
        limitAtomic={limitAtomic}
        committedAtomic={committedAtomic}
        depositAtomic={depositAtomic}
        close={props.close}
        review={props.review}
        confirm={props.confirm}
      />
    );
  if (notice.kind === POOL_NOTICE.SELLER_CHANNEL)
    return <SellerChannelNotice close={props.close} review={props.review} />;
  const kind =
    notice.kind === POOL_NOTICE.PENDING || notice.kind === POOL_NOTICE.OPENING
      ? notice.kind
      : POOL_NOTICE.NEUTRAL;
  return (
    <ChannelWaitNotice
      copy={WAIT_COPY[kind]}
      checking={loading}
      close={props.close}
      check={() => void Promise.all([refresh(), pool.refresh()])}
      review={props.review}
    />
  );
}

export function ChannelLimitNotice({
  limitAtomic,
  committedAtomic,
  depositAtomic,
  busy,
  failure,
  close,
  raise,
  review,
}: {
  limitAtomic: string;
  committedAtomic: string;
  depositAtomic: string;
  busy: boolean;
  failure: string;
  close(): void;
  raise(budgetAtomic: string): void;
  review(): void;
}) {
  const view = channelLimitView({
    limitAtomic,
    committedAtomic,
    depositAtomic,
  });
  const [value, setValue] = useState(() => usdcDigits(view.minimumAtomic));
  const parsed = channelDepositAtomic(value);
  const error = channelLimitAmountError(value, view.minimumAtomic);
  return (
    <Modal title="Channel spending limit reached" close={close}>
      <DetailSummary
        status={{ label: 'Limit reached', tone: TONE.WARNING }}
        totals={[
          { label: 'Limit', value: usdc(limitAtomic) },
          { label: 'Deposits in channels', value: usdc(committedAtomic) },
          { label: 'Free under limit', value: usdc(view.freeAtomic) },
        ]}
      />
      <Notice tone={TONE.WARNING}>
        {'A new channel needs ' +
          usdc(depositAtomic) +
          ' free under the limit.'}
      </Notice>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (parsed !== null && !error) raise(String(parsed));
        }}
      >
        <AmountEditor
          id="channel-limit-amount"
          label="New limit · USDC"
          value={value}
          onChange={setValue}
          unit="USDC"
          presets={[]}
          parse={channelDepositAtomic}
          format={(atomic) => usdcDigits(String(atomic))}
          step={BigInt(depositAtomic)}
          error={error || failure}
          help="Your limit covers open channels too."
        />
        <FormActions>
          <Button type="button" onClick={review}>
            Review channels
          </Button>
          <Button
            type="submit"
            variant={BUTTON_VARIANT.PRIMARY}
            disabled={busy || parsed === null || !!error}
          >
            Raise limit
          </Button>
        </FormActions>
      </form>
    </Modal>
  );
}

function ChannelWaitNotice({
  copy,
  checking,
  close,
  check,
  review,
}: {
  copy: { title: string; message: string };
  checking: boolean;
  close(): void;
  check(): void;
  review(): void;
}) {
  return (
    <Modal title={copy.title} close={close}>
      <Notice tone={TONE.INFO}>{copy.message}</Notice>
      <FormActions>
        <Button type="button" onClick={review}>
          Review channels
        </Button>
        <Button
          type="button"
          variant={BUTTON_VARIANT.PRIMARY}
          disabled={checking}
          onClick={check}
        >
          Check again
        </Button>
      </FormActions>
    </Modal>
  );
}

function SellerChannelNotice({
  close,
  review,
}: {
  close(): void;
  review(): void;
}) {
  return (
    <Modal title="This seller can't open a new channel yet" close={close}>
      <Notice tone={TONE.INFO}>
        Your last channel with this seller is not finished or its history is
        full. Choose another seller.
      </Notice>
      <FormActions>
        <Button type="button" variant={BUTTON_VARIANT.PRIMARY} onClick={review}>
          Review channels
        </Button>
      </FormActions>
    </Modal>
  );
}

function ChannelLimitDialog({
  buyer,
  policyId,
  limitAtomic,
  committedAtomic,
  depositAtomic,
  close,
  review,
  confirm,
}: {
  buyer: X402View;
  policyId: string;
  limitAtomic: string;
  committedAtomic: string;
  depositAtomic: string;
  close(): void;
  review(): void;
  confirm(policyId: string): void;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  async function raise(budgetAtomic: string) {
    setBusy(true);
    setFailure('');
    const result = await buyer
      .run({
        action: X402_ACTION.CONFIGURE_WHEN_EXHAUSTED,
        policyId,
        setting: { mode: CHANNEL_WHEN_EXHAUSTED.CONTINUE, budgetAtomic },
      })
      .catch(() => undefined);
    if (
      !result ||
      result.error ||
      result.channels?.continueBudgetAtomic !== budgetAtomic
    ) {
      setBusy(false);
      setFailure(
        result?.error ?? 'Could not save the continue limit. Try again.',
      );
      return;
    }
    confirm(policyId);
  }
  return (
    <ChannelLimitNotice
      limitAtomic={limitAtomic}
      committedAtomic={committedAtomic}
      depositAtomic={depositAtomic}
      busy={busy}
      failure={failure}
      close={close}
      raise={(atomic) => void raise(atomic)}
      review={review}
    />
  );
}
