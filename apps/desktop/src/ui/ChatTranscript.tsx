import { ArrowDown, Check, Copy, PencilSimple } from '@phosphor-icons/react';
import type { ReactNode } from 'react';

import type { ChatMessage, ChatSession } from './chat-state';
import { ChatAnswer } from './ChatAnswer';
import { ChatUserMessage } from './ChatUserMessage';
import { BUTTON_VARIANT, CHAT_ROLE } from './constants';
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
  return (
    <div
      className="chat-transcript"
      role="log"
      aria-label="Conversation"
      aria-live="off"
    >
      {turns.map(({ id, user, answer }) => (
        <div className="chat-turn" key={id}>
          {user && (
            <ChatUserMessage
              text={user.text}
              sentAt={user.sentAt}
              action={
                <>
                  <IconButton
                    label={
                      copied === user.id ? 'Message copied' : 'Copy message'
                    }
                    title="Copy message"
                    onClick={() => onCopy(user.text, user.id)}
                  >
                    {copied === user.id ? (
                      <Check size={14} />
                    ) : (
                      <Copy size={14} />
                    )}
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
              recovery={recovery(answer, user)}
              run={session.run}
              copied={copied === answer.id}
              canReuse={answer === session.messages.at(-1) && !!lastUser}
              reuseDisabled={busy || !online}
              onCopy={() => onCopy(answer.text, answer.id)}
              onReuse={() => {
                if (!lastUser) return;
                onDraft(lastUser.text);
              }}
              onDetails={() => onDetails(answer.id)}
            />
          )}
        </div>
      ))}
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
