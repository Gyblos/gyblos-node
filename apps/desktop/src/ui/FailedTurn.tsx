import { useState } from 'react';

import { channelBlockerMessage } from '@gyblos/node/buyer-channel-message';
import { isChannelBlocker } from '@gyblos/protocol/buyer-api';

import { CHAT_FAILURE, isUnchargedFailure, PAYMENT_METHOD } from '../constants';
import { MONEY_COPY } from '../money-copy';
import {
  isSellerRefusal,
  NEVER_SENT_REASON,
  neverSentCopy,
  NOT_SENT_TEXT,
} from '../never-sent';
import { X402_ACTION } from '../x402-model';
import { sellerReviewBlocker, type ChatMessage } from './chat-state';
import { BUTTON_VARIANT } from './constants';
import { ExhaustedTurn } from './ExhaustedTurn';
import { moneyTurn } from './money-turn';
import { MoneyTurn } from './MoneyTurn';
import { Notice } from './Notice';
import { ShortWalletTurn } from './ShortWalletTurn';
import { Button } from './UI';
import { keyReviewStatus } from './useUsdcApiKeys';
import type { X402View } from './useX402';
import { exhaustedView } from './when-exhausted';

const NOT_CHARGED = ' No charge was made for this turn.';

function beforeSending(reason: ChatMessage['failureReason']) {
  switch (reason) {
    case CHAT_FAILURE.QUOTE_EXPIRED:
      return 'The seller quote expired before the buyer sent this question.';
    case CHAT_FAILURE.TOKENIZER_UNAVAILABLE:
      return 'The buyer could not prepare the token counter before sending this question.';
    case CHAT_FAILURE.PEER:
      return 'The buyer could not open a channel with this seller before sending this question.';
    case CHAT_FAILURE.STALE_OFFER:
      return 'Refresh the model list to verify the seller and its current price before sending.';
    case CHAT_FAILURE.NOT_SENT:
      return NOT_SENT_TEXT;
    case NEVER_SENT_REASON.NOT_PREPARED:
      return neverSentCopy(NEVER_SENT_REASON.SELLER_UNAVAILABLE);
    default:
      return neverSentCopy(reason);
  }
}

function failureExplanation(
  message: ChatMessage,
  free: boolean,
  stopped: string | undefined,
) {
  const cost = message.metrics?.cost;
  const charge = !cost
    ? ' The final charge is unknown.'
    : cost.amount === '0'
      ? NOT_CHARGED
      : '';
  if (stopped) return stopped + NOT_CHARGED;
  switch (message.failureReason) {
    case CHAT_FAILURE.FREE_LIMIT:
      return (
        (message.text
          ? 'This response is incomplete because the stream reached an output limit. Ask for a shorter answer or choose a model with a higher limit.'
          : 'Shorten the question or choose a model with a higher limit.') +
        (free ? '' : charge)
      );
    case CHAT_FAILURE.KEY_REVIEW_NOT_SENT:
      return 'An API key spending review paused Desktop and connected tools before this question was sent. No charge was made for this turn.';
    case CHAT_FAILURE.KEY_REVIEW:
      return (
        'An API key spending review paused Desktop and connected tools for this request.' +
        charge
      );
    case CHAT_FAILURE.CUT_UNCHARGED:
      return MONEY_COPY.cutUncharged;
    case CHAT_FAILURE.UNSERVED:
      return MONEY_COPY.unserved;
    case CHAT_FAILURE.FREE_DAILY_CAP:
    case CHAT_FAILURE.FREE_BUYER_CAP:
      return MONEY_COPY.freeAllowance + (free ? '' : charge);
    case CHAT_FAILURE.DECLINED:
      return 'The seller declined this question before charging you.';
    default:
      return free
        ? 'The free response was interrupted. Any text shown is incomplete.'
        : 'The USDC response was interrupted.' + charge;
  }
}

function useRecoveryStatus(shared: boolean, buyer?: X402View) {
  const [observation, setObservation] = useState('');
  const [checking, setChecking] = useState(false);
  async function checkStatus() {
    if (shared) {
      setChecking(true);
      setObservation(await keyReviewStatus(buyer?.state.policy?.policyId));
      setChecking(false);
      return;
    }
    const status = await buyer?.run({ action: X402_ACTION.REVIEW });
    const budgetStatus =
      status?.error || !status?.summary.available
        ? 'The status check was unavailable.'
        : status.summary.blocked || status.summary.uncertain
          ? 'The desktop budget still has spending under review.'
          : 'The desktop budget reports no pending review.';
    setObservation(
      budgetStatus + ' The charge for this turn remains unconfirmed.',
    );
  }
  return { observation, checking, checkStatus };
}

type FailedTurnProps = {
  message: ChatMessage;
  buyer?: X402View;
  separateDraft: boolean;
  onReview?: () => void;
  onCheckChannels?: () => void;
  onConnections: () => void;
  onSellers: () => void;
  onEdit: () => void;
  onSettings: () => void;
  onConfirmedReplacement?: () => void;
  onSendAgain?: () => void;
};
export function FailedTurn(props: FailedTurnProps) {
  if (props.message.failureReason === CHAT_FAILURE.WALLET_SHORT)
    return (
      <ShortWalletTurn buyer={props.buyer} onSendAgain={props.onSendAgain} />
    );
  const view = exhaustedView(
    props.message.failureReason,
    props.buyer?.state.channels,
  );
  if (view)
    return (
      <ExhaustedTurn
        view={view}
        message={props.message}
        buyer={props.buyer}
        onSettings={props.onSettings}
        onCheckChannels={props.onCheckChannels}
        onConfirmed={props.onConfirmedReplacement}
        onSendAgain={props.onSendAgain}
      />
    );
  const money = moneyTurn(props.message);
  if (money) return <MoneyTurn {...props} view={money} />;
  return <RecoverableTurn {...props} />;
}

function RecoverableTurn({
  message,
  buyer,
  separateDraft,
  onReview,
  onConnections,
  onSellers,
  onEdit,
}: FailedTurnProps) {
  const reason = message.failureReason;
  const charged = !!message.metrics?.cost;
  const declined = isUnchargedFailure(reason);
  const shared =
    reason === CHAT_FAILURE.KEY_REVIEW_NOT_SENT ||
    reason === CHAT_FAILURE.KEY_REVIEW;
  const { observation, checking, checkStatus } = useRecoveryStatus(
    shared,
    buyer,
  );
  const free =
    message.model.free && message.paymentMethod === PAYMENT_METHOD.USDC;
  const sameSession =
    message.paymentMethod === PAYMENT_METHOD.USDC &&
    !!message.paymentSessionId &&
    message.paymentSessionId === buyer?.state.summary.sessionId;
  const channel =
    isChannelBlocker(reason) && reason !== CHAT_FAILURE.KEY_REVIEW
      ? reason
      : undefined;
  const seller = sellerReviewBlocker(channel);
  const stopped = channel
    ? channelBlockerMessage(channel)
    : beforeSending(reason);
  return (
    <>
      <Notice>
        {failureExplanation(message, free, stopped)}
        {observation && (shared || !charged) && ' ' + observation}
      </Notice>
      <div className="answer-actions">
        {channel ? (
          <Button
            variant={BUTTON_VARIANT.SECONDARY}
            onClick={seller ? onSellers : onReview}
          >
            {seller ? 'Review sellers' : 'Review in Billing'}
          </Button>
        ) : isSellerRefusal(reason) ? (
          <Button variant={BUTTON_VARIANT.SECONDARY} onClick={onSellers}>
            Review sellers
          </Button>
        ) : declined || stopped || ((free || charged) && !shared) ? (
          <Button variant={BUTTON_VARIANT.SECONDARY} onClick={onEdit}>
            {separateDraft ? 'Edit in new chat' : 'Edit question'}
          </Button>
        ) : sameSession ? (
          <Button
            variant={BUTTON_VARIANT.SECONDARY}
            disabled={buyer?.busy || checking}
            onClick={() => void checkStatus()}
          >
            Check status
          </Button>
        ) : (
          <Button
            variant={BUTTON_VARIANT.SECONDARY}
            onClick={shared ? onConnections : onReview}
          >
            {shared ? 'Review in API keys' : 'Review in Billing'}
          </Button>
        )}
      </div>
    </>
  );
}
