import { memo, type ReactNode } from 'react';

import {
  MESSAGE_STATE,
  type ChatMessage,
  type ChatSession,
} from './chat-state';
import { ChatAnswer } from './ChatAnswer';
import { ChatUserMessage } from './ChatUserMessage';
import { BUTTON_VARIANT, CHAT_ROLE } from './constants';
import { ArrowDown, Check, Copy, PencilSimple } from './Icons';
import { Button, IconButton } from './UI';

export type ChatTurn = { id: string; user?: ChatMessage; answer?: ChatMessage };

export function groupTurns(messages: readonly ChatMessage[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  for (const message of messages) {
    const last = turns.at(-1);
    if (!last || message.role === CHAT_ROLE.USER || last.answer) {
      turns.push({ id: message.id });
    }
    const turn = turns.at(-1);
    if (!turn) continue;
    if (message.role === CHAT_ROLE.USER) turn.user = message;
    else turn.answer = message;
  }
  return turns;
}

type TurnViewProps = {
  user?: ChatMessage;
  answer?: ChatMessage;
  recovery: ReactNode;
  run: ChatSession['run'];
  copiedUser: boolean;
  copiedAnswer: boolean;
  canReuse: boolean;
  reuseDisabled: boolean;
  reuseText: string | null;
  onCopy(text: string, id: string): void;
  onDraft(text: string): void;
  onDetails(id: string): void;
};

const ChatTurnView = memo(function ChatTurnView({
  user,
  answer,
  recovery,
  run,
  copiedUser,
  copiedAnswer,
  canReuse,
  reuseDisabled,
  reuseText,
  onCopy,
  onDraft,
  onDetails,
}: TurnViewProps) {
  return (
    <div className="chat-turn">
      {user && (
        <ChatUserMessage
          text={user.text}
          sentAt={user.sentAt}
          action={
            <>
              <IconButton
                label={copiedUser ? 'Message copied' : 'Copy message'}
                title="Copy message"
                onClick={() => onCopy(user.text, user.id)}
              >
                {copiedUser ? <Check size={14} /> : <Copy size={14} />}
              </IconButton>
              <IconButton
                label="Edit message"
                title="Edit in composer"
                onClick={() => onDraft(user.text)}
              >
                <PencilSimple size={14} />
              </IconButton>
            </>
          }
        />
      )}
      {answer && (
        <ChatAnswer
          message={answer}
          recovery={recovery}
          run={run}
          copied={copiedAnswer}
          canReuse={canReuse}
          reuseDisabled={reuseDisabled}
          onCopy={() => onCopy(answer.text, answer.id)}
          onReuse={() => {
            if (reuseText !== null) onDraft(reuseText);
          }}
          onDetails={() => onDetails(answer.id)}
        />
      )}
    </div>
  );
});

type Props = {
  turns: readonly ChatTurn[];
  session: ChatSession;
  copied: string;
  online: boolean;
  busy: boolean;
  recovery(answer: ChatMessage, user?: ChatMessage): ReactNode;
  onCopy(text: string, id: string): void;
  onDraft(text: string): void;
  onDetails(id: string): void;
};

export function ChatTranscript({
  turns,
  session,
  copied,
  online,
  busy,
  recovery,
  onCopy,
  onDraft,
  onDetails,
}: Props) {
  const lastUser = [...session.messages]
    .reverse()
    .find((message) => message.role === CHAT_ROLE.USER);
  const lastMessage = session.messages.at(-1);
  return (
    <div
      className="chat-transcript"
      role="log"
      aria-label="Conversation"
      aria-live="off"
    >
      {turns.map(({ id, user, answer }) => {
        const canReuse = answer === lastMessage && !!lastUser;
        return (
          <ChatTurnView
            key={id}
            user={user}
            answer={answer}
            recovery={answer ? recovery(answer, user) : null}
            run={answer?.state === MESSAGE_STATE.PENDING ? session.run : null}
            copiedUser={!!user && copied === user.id}
            copiedAnswer={!!answer && copied === answer.id}
            canReuse={canReuse}
            reuseDisabled={canReuse && (busy || !online)}
            reuseText={lastUser?.text ?? null}
            onCopy={onCopy}
            onDraft={onDraft}
            onDetails={onDetails}
          />
        );
      })}
    </div>
  );
}

export function ChatLatestButton({
  visible,
  onJump,
}: {
  visible: boolean;
  onJump(): void;
}) {
  return (
    visible && (
      <div className="latest-wrap">
        <Button variant={BUTTON_VARIANT.SECONDARY} onClick={onJump}>
          <ArrowDown size={14} />
          Latest
        </Button>
      </div>
    )
  );
}
