import { ArrowsClockwise } from '@phosphor-icons/react';
import { useState } from 'react';

import { BUYER_SESSION_DEFAULT_POLICY } from '@gyblos/config/batch-session';
import { channelBlockerMessage } from '@gyblos/node/buyer-channel-message';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { X402_ACTION } from '../x402-model';
import type { ChatMessage } from './chat-state';
import { BUTTON_VARIANT } from './constants';
import { FormActions } from './Form';
import { Modal } from './Modal';
import { MotionPresence } from './Motion';
import { Notice } from './Notice';
import { TONE } from './status-tone';
import { Button } from './UI';
import type { X402View } from './useX402';
import {
  EXHAUSTED_COPY,
  EXHAUSTED_VIEW,
  type ExhaustedView,
} from './when-exhausted';

export function ContinuedNote({ message }: { message: ChatMessage }) {
  if (!message.continuedDepositAtomic || !message.seller) return null;
  return (
    <p className="continued-note" role="status">
      <ArrowsClockwise size={14} aria-hidden="true" />
      {EXHAUSTED_COPY.continued(message.seller, message.continuedDepositAtomic)}
    </p>
  );
}

function ChannelDialog({
  seller,
  depositAtomic,
  open,
  close,
  confirm,
}: {
  seller: string;
  depositAtomic: string;
  open: boolean;
  close(): void;
  confirm(): void;
}) {
  return (
    <MotionPresence>
      {open && (
        <Modal
          title="Open a channel"
          description={EXHAUSTED_COPY.openChannel(seller, depositAtomic)}
          size="sm"
          close={close}
        >
          <FormActions>
            <Button onClick={close}>Cancel</Button>
            <Button variant={BUTTON_VARIANT.PRIMARY} onClick={confirm}>
              Open channel
            </Button>
          </FormActions>
        </Modal>
      )}
    </MotionPresence>
  );
}

export function ExhaustedTurn({
  view,
  message,
  buyer,
  onSettings,
  onConfirmed,
}: {
  view: ExhaustedView;
  message: ChatMessage;
  buyer?: X402View;
  onSettings(): void;
  onConfirmed?(): void;
}) {
  const [asking, setAsking] = useState(false);
  const [failure, setFailure] = useState('');
  const policy = buyer?.state.policy;
  const seller = message.seller ?? EXHAUSTED_COPY.sameSeller;
  const depositAtomic =
    policy?.depositAtomic ?? BUYER_SESSION_DEFAULT_POLICY.depositAtomic;
  if (view === EXHAUSTED_VIEW.STOP)
    return (
      <>
        <Notice tone={TONE.WARNING}>{EXHAUSTED_COPY.stopChannel}</Notice>
        <div className="answer-actions">
          <Button variant={BUTTON_VARIANT.PRIMARY} onClick={onSettings}>
            Change setting
          </Button>
        </div>
      </>
    );
  if (view === EXHAUSTED_VIEW.ASK)
    return (
      <>
        <Notice tone={TONE.WARNING}>
          {EXHAUSTED_COPY.askReplacement(seller, depositAtomic)}
        </Notice>
        <div className="answer-actions">
          {onConfirmed && (
            <Button
              variant={BUTTON_VARIANT.PRIMARY}
              disabled={buyer?.busy}
              onClick={() => setAsking(true)}
            >
              Open a channel
            </Button>
          )}
          <Button variant={BUTTON_VARIANT.SECONDARY} onClick={onSettings}>
            Go to Settings
          </Button>
        </div>
        <ChannelDialog
          seller={seller}
          depositAtomic={depositAtomic}
          open={asking}
          close={() => setAsking(false)}
          confirm={() => {
            setAsking(false);
            onConfirmed?.();
          }}
        />
      </>
    );
  const limitAtomic =
    buyer?.state.channels?.continueBudgetAtomic ?? policy?.renewalBudgetAtomic;
  async function askMe() {
    if (!policy) return;
    setFailure('');
    const result = await buyer?.run({
      action: X402_ACTION.CONFIGURE_WHEN_EXHAUSTED,
      policyId: policy.policyId,
      setting: { mode: CHANNEL_WHEN_EXHAUSTED.ASK },
    });
    if (
      !result ||
      result.error ||
      result.channels?.whenExhausted !== CHANNEL_WHEN_EXHAUSTED.ASK
    )
      setFailure(
        result?.error ?? 'Could not save the payment channel setting.',
      );
  }
  return (
    <>
      <Notice tone={TONE.WARNING}>
        {limitAtomic
          ? EXHAUSTED_COPY.continueLimit(limitAtomic, seller)
          : channelBlockerMessage(SESSION_CODES.LIMIT)}
      </Notice>
      <div className="answer-actions">
        <Button variant={BUTTON_VARIANT.PRIMARY} onClick={onSettings}>
          Raise limit
        </Button>
        <Button
          variant={BUTTON_VARIANT.SECONDARY}
          disabled={!policy || buyer?.busy}
          onClick={() => void askMe()}
        >
          Ask me
        </Button>
      </div>
      {failure && <p role="status">{failure}</p>}
    </>
  );
}
