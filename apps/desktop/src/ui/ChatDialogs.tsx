import { ChatCircle, Check, Plus } from '@phosphor-icons/react';
import { useState } from 'react';

import { CHAT_STORAGE_STATE, DESKTOP_ACTIVITY } from '../constants';
import type { X402Record } from '../x402-model';
import { activityDate } from './activity-presentation';
import { conversationSummary } from './chat-history';
import type { ChatSession } from './chat-state';
import { BUTTON_VARIANT } from './constants';
import { Modal } from './Modal';
import { MotionPresence } from './Motion';
import { ResponseMetrics } from './ResponseMetrics';
import { toolName, type ToolId } from './tools';
import {
  Avatar,
  Button,
  List,
  ListRow,
  Note,
  RowCopy,
  SearchField,
} from './UI';
import { chatArchiveLabel } from './useChatArchive';

type HistoryProps = {
  open: boolean;
  close(): void;
  storageState: (typeof CHAT_STORAGE_STATE)[keyof typeof CHAT_STORAGE_STATE];
  sessions: readonly ChatSession[];
  activeId: string;
  onOpenSession(id: string): void;
  onNewConversation(): void;
  onReviewX402?(): void;
};

export function ChatHistoryDialog({
  open,
  close,
  storageState,
  sessions,
  activeId,
  onOpenSession,
  onNewConversation,
  onReviewX402,
}: HistoryProps) {
  const [search, setSearch] = useState('');
  const history = sessions
    .filter((item) => item.messages.length || item.draft.trim())
    .filter((item) => item.title.toLowerCase().includes(search.toLowerCase()))
    .slice()
    .reverse();
  return (
    <MotionPresence>
      {open && (
        <Modal title="Recent conversations" compact close={close}>
          <Note>{chatArchiveLabel(storageState)}</Note>
          <SearchField
            label="Search conversations"
            placeholder="Search conversations…"
            value={search}
            onValueChange={setSearch}
          />
          <List label="Conversation history">
            {history.map((item) => (
              <ChatHistoryEntry
                key={item.id}
                item={item}
                active={item.id === activeId}
                onOpen={() => onOpenSession(item.id)}
                onReviewX402={onReviewX402}
                close={close}
              />
            ))}
            {!history.length && (
              <p className="ui-list-empty">
                {search
                  ? 'No matching conversations.'
                  : 'Your conversations will appear here.'}
              </p>
            )}
          </List>
          <Button
            variant={BUTTON_VARIANT.SECONDARY}
            className="wide"
            onClick={() => {
              close();
              onNewConversation();
            }}
          >
            <Plus size={15} />
            New conversation
          </Button>
        </Modal>
      )}
    </MotionPresence>
  );
}

export function ChatMetricsDialog({
  details,
  session,
  records,
  close,
}: {
  details: string | null;
  session: ChatSession;
  records?: readonly X402Record[];
  close(): void;
}) {
  return (
    <MotionPresence>
      {details &&
        session.messages
          .filter((message) => message.id === details)
          .map((message) => (
            <Modal key={message.id} title="Response metrics" close={close}>
              <ResponseMetrics message={message} records={records} />
            </Modal>
          ))}
    </MotionPresence>
  );
}

export function ChatToolsDialog({
  pendingSend,
  close,
  onContinue,
  onWithoutTools,
}: {
  pendingSend: { text: string; tools: ToolId[] } | null;
  close(): void;
  onContinue(text: string, tools: ToolId[]): void;
  onWithoutTools(text: string): void;
}) {
  return (
    <MotionPresence>
      {pendingSend && (
        <Modal title="Use these web tools?" compact close={close}>
          <p className="modal-note">
            This conversation would share your request with{' '}
            {pendingSend.tools.map(toolName).join(', ')}.
          </p>
          <div className="tool-request-preview">{pendingSend.text}</div>
          <Note>These tools can access the web for this request.</Note>
          <Button
            variant={BUTTON_VARIANT.PRIMARY}
            className="wide"
            onClick={() => onContinue(pendingSend.text, pendingSend.tools)}
          >
            Continue with these tools
          </Button>
          <Button
            className="wide"
            onClick={() => onWithoutTools(pendingSend.text)}
          >
            Send without web tools
          </Button>
        </Modal>
      )}
    </MotionPresence>
  );
}

function ChatHistoryEntry({
  item,
  active,
  onOpen,
  onReviewX402,
  close,
}: {
  item: ChatSession;
  active: boolean;
  onOpen(): void;
  onReviewX402?(): void;
  close(): void;
}) {
  const summary = conversationSummary(item);
  return (
    <div className="chat-history-entry">
      <ListRow
        selected={active}
        leading={
          <Avatar>
            <ChatCircle size={16} />
          </Avatar>
        }
        onActivate={onOpen}
        trailing={active ? <Check size={14} /> : null}
      >
        <RowCopy
          title={item.title}
          detail={
            summary.prompts +
            ' prompts · ' +
            summary.x402Replies +
            ' x402 replies · ' +
            summary.previewReplies +
            ' simulated replies'
          }
        />
        {summary.lastSentAt !== null && (
          <small className="chat-history-date">
            {activityDate(summary.lastSentAt)}
          </small>
        )}
      </ListRow>
      {summary.x402SessionIds.length > 0 && (
        <div className="chat-history-sessions">
          {summary.x402SessionIds.map((id) => {
            return (
              <Button
                key={id}
                onClick={() => {
                  close();
                  onReviewX402?.();
                }}
                title="View shared session consumption and payment"
              >
                <span>
                  Session {id.slice(0, DESKTOP_ACTIVITY.DISPLAY_ID_CHARACTERS)}
                </span>
                <small>View x402 payments</small>
              </Button>
            );
          })}
        </div>
      )}
    </div>
  );
}
