// Presents a response on the shared reading surface with the Gyblos generation signal.
// Execution, clipboard state and session transitions remain with the caller.
import { memo, type ReactNode } from 'react';

import { AnswerModel } from './AnswerModel';
import {
  CHAT_PHASE,
  MESSAGE_STATE,
  messageStreaming,
  responseDetailsAvailable,
  type ChatMessage,
  type ChatRun,
} from './chat-state';
import { AssistantProgress } from './ChatMessageParts';
import { ContinuedNote } from './ExhaustedTurn';
import { Check, Copy, Info, PencilSimple } from './Icons';
import { MessageText as MarkdownText } from './MessageText';
import { ResponseSummary } from './ResponseSummary';
import { SIGNAL_STATE } from './Signal';
import { SignalFace } from './SignalFace';
import { TurnActivity } from './TurnActivity';
import { IconButton } from './UI';

const MessageText = memo(MarkdownText);

type Props = {
  recovery?: ReactNode;
  message: ChatMessage;
  run: ChatRun | null;
  copied: boolean;
  canReuse: boolean;
  reuseDisabled: boolean;
  onCopy: () => void;
  onReuse: () => void;
  onDetails: () => void;
};

function AnswerActions({
  recovery,
  message,
  copied,
  canReuse,
  reuseDisabled,
  onCopy,
  onReuse,
  onDetails,
}: Props) {
  if (message.state === MESSAGE_STATE.PENDING) return null;
  return (
    <div className="answer-actions">
      {message.text && <AnswerModel model={message.model} />}
      {message.state === MESSAGE_STATE.COMPLETE && (
        <ResponseSummary message={message} />
      )}
      {!recovery && message.state !== MESSAGE_STATE.COMPLETE && (
        <span className="answer-state" role="status">
          {message.text ? 'Stopped, partial response' : 'Stopped'}
        </span>
      )}
      {message.text && (
        <IconButton
          label={copied ? 'Response copied' : 'Copy response'}
          onClick={onCopy}
        >
          {copied ? (
            <Check size={16} weight="light" />
          ) : (
            <Copy size={16} weight="light" />
          )}
        </IconButton>
      )}
      {!recovery && canReuse && (
        <IconButton
          label="Reuse question"
          title="Edit question before sending"
          disabled={reuseDisabled}
          onClick={onReuse}
        >
          <PencilSimple size={16} weight="light" />
        </IconButton>
      )}
      {responseDetailsAvailable(message) && (
        <IconButton
          label="Response details"
          title="Response details"
          onClick={onDetails}
        >
          <Info size={16} weight="light" />
        </IconButton>
      )}
    </div>
  );
}

export function ChatAnswer(props: Props) {
  const { message, run } = props;
  const streaming = messageStreaming(message);
  return (
    <article
      className="chat-answer"
      aria-label="Assistant"
      data-streaming={streaming || undefined}
    >
      {message.activity && (
        <TurnActivity
          timing={message.activity}
          state={message.state}
          hasText={!!message.text}
        />
      )}
      {!message.activity && message.state === MESSAGE_STATE.PENDING && (
        <AssistantProgress
          mark={
            <SignalFace
              state={
                run?.phase === CHAT_PHASE.CONNECTING
                  ? SIGNAL_STATE.CONNECTING
                  : run?.phase === CHAT_PHASE.TOOLS
                    ? SIGNAL_STATE.WORKING
                    : SIGNAL_STATE.RESPONDING
              }
            />
          }
        >
          {run?.phase === CHAT_PHASE.TOOLS
            ? 'Using tools…'
            : run?.phase === CHAT_PHASE.CONNECTING
              ? 'Connecting…'
              : message.text || run?.phase === CHAT_PHASE.RESPONDING
                ? 'Writing…'
                : 'Preparing response'}
        </AssistantProgress>
      )}
      {message.text ? (
        <MessageText
          text={message.text}
          streaming={streaming}
          cacheKey={message}
        />
      ) : !props.recovery && message.state === MESSAGE_STATE.STOPPED ? (
        <p className="stopped-note">Stopped before a response arrived.</p>
      ) : null}
      <ContinuedNote message={message} />
      {props.recovery}
      <AnswerActions {...props} />
    </article>
  );
}
