import { useState } from 'react';

import {
  BATCH_SESSION_DEFAULTS,
  BUYER_SESSION_DEFAULT_POLICY,
} from '@gyblos/config/batch-session';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';

import {
  channelDepositAtomic,
  fundingAmount,
  usdcDigits,
} from '../funding/model';
import { X402_ACTION } from '../x402-model';
import { AmountEditor } from './AmountEditor';
import { BUTTON_VARIANT } from './constants';
import { DetailSummary } from './DetailSummary';
import { FormActions } from './Form';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { channelLimitAmountError, channelLimitView } from './paid-pick';
import { TONE } from './status-tone';
import { Button } from './UI';
import type { X402View } from './useX402';

const usdc = (atomic: string) => usdcDigits(atomic) + ' USDC';

export function LimitStep({
  buyer,
  policy,
  heldAtomic,
  close,
  review,
  confirm,
}: {
  buyer: X402View;
  policy: NonNullable<X402View['state']['policy']>;
  heldAtomic: string | null;
  close(): void;
  review(): void;
  confirm(policyId: string): void;
}) {
  const limitAtomic =
    buyer.state.channels?.continueBudgetAtomic ?? policy.renewalBudgetAtomic;
  const depositAtomic =
    policy.depositAtomic ?? BUYER_SESSION_DEFAULT_POLICY.depositAtomic;
  if (
    limitAtomic &&
    heldAtomic !== null &&
    channelLimitView({
      limitAtomic,
      committedAtomic: heldAtomic,
      depositAtomic,
    }).missingAtomic !== '0'
  )
    return (
      <ChannelLimitDialog
        buyer={buyer}
        policyId={policy.policyId}
        limitAtomic={limitAtomic}
        committedAtomic={heldAtomic}
        depositAtomic={depositAtomic}
        close={close}
        review={review}
        confirm={confirm}
      />
    );
  return <MinimumDepositNotice close={close} deposit={policy.depositAtomic} />;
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
          { label: 'In open channels', value: usdc(committedAtomic) },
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

export function ChannelOpeningNotice({
  checking,
  close,
  check,
  review,
}: {
  checking: boolean;
  close(): void;
  check(): void;
  review(): void;
}) {
  return (
    <Modal title="A channel is still opening" close={close}>
      <Notice tone={TONE.INFO}>
        A previous channel is still opening. A new channel can open when it is
        ready.
      </Notice>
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
