import { ArrowsClockwise } from '@phosphor-icons/react';
import { useState } from 'react';

import { BUYER_SESSION_DEFAULT_POLICY } from '@gyblos/config/batch-session';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';

import { X402_ACTION } from '../x402-model';
import type { ChatMessage } from './chat-state';
import { BUTTON_VARIANT } from './constants';
import { FormActions } from './Form';
import { Modal } from './Modal';
import { MotionPresence } from './Motion';
import { Notice } from './Notice';
import { ShortWalletTurn } from './ShortWalletTurn';
import { TONE } from './status-tone';
import { Button } from './UI';
import { useBuyerFunding } from './useBuyerFunding';
import type { X402View } from './useX402';
import {
  EXHAUSTED_COPY,
  EXHAUSTED_VIEW,
  limitTurnFunding,
  limitTurnView,
  replacementWalletShort,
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

type TurnProps = {
  message: ChatMessage;
  buyer?: X402View;
  onSettings(): void;
  onCheckChannels?(): void;
  onConfirmed?(): void;
  onSendAgain?(): void;
};
function sellerOf(message: ChatMessage) {
  return message.seller ?? EXHAUSTED_COPY.sameSeller;
}
function StopTurn({ onSettings }: TurnProps) {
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
}
function AskTurn({ message, buyer, onSettings, onConfirmed }: TurnProps) {
  const [asking, setAsking] = useState(false);
  const seller = sellerOf(message);
  const depositAtomic =
    buyer?.state.policy?.depositAtomic ??
    BUYER_SESSION_DEFAULT_POLICY.depositAtomic;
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
}
function LimitTurn({
  message,
  buyer,
  onSettings,
  onCheckChannels,
  onSendAgain,
}: TurnProps) {
  const [failure, setFailure] = useState('');
  const policy = buyer?.state.policy;
  const { funding } = useBuyerFunding(
    ...limitTurnFunding(message.model, policy),
  );
  const view = limitTurnView(
    buyer?.state.channels?.continueBudgetAtomic ?? policy?.renewalBudgetAtomic,
    sellerOf(message),
  );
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
  if (
    replacementWalletShort(
      funding,
      policy?.depositAtomic ?? BUYER_SESSION_DEFAULT_POLICY.depositAtomic,
    )
  )
    return <ShortWalletTurn buyer={buyer} onSendAgain={onSendAgain} />;
  return (
    <>
      <Notice tone={TONE.WARNING}>{view.text}</Notice>
      {view.limited ? (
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
      ) : (
        <div className="answer-actions">
          <Button variant={BUTTON_VARIANT.SECONDARY} onClick={onCheckChannels}>
            Check channels
          </Button>
        </div>
      )}
      {failure && <p role="status">{failure}</p>}
    </>
  );
}
export function ExhaustedTurn({
  view,
  ...props
}: TurnProps & { view: ExhaustedView }) {
  if (view === EXHAUSTED_VIEW.STOP) return <StopTurn {...props} />;
  if (view === EXHAUSTED_VIEW.ASK) return <AskTurn {...props} />;
  return <LimitTurn {...props} />;
}
