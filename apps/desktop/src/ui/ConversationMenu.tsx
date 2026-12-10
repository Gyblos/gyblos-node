import {
  Copy,
  DotsThree,
  PencilSimple,
  Plus,
  PushPin,
  Trash,
} from '@phosphor-icons/react';
import { useEffect, useState, useSyncExternalStore } from 'react';

import type { ChatController } from './chat-controller';
import { conversationMarkdown } from './chat-history';
import type { ChatSession } from './chat-state';
import { BUTTON_VARIANT } from './constants';
import { Dropdown } from './Dropdown';
import { FormActions, FormField, FormInput } from './Form';
import { Modal } from './Modal';
import { MotionPresence } from './Motion';
import { Button, MenuItem } from './UI';

const RENAME_INPUT_ID = 'preview-conversation-name';
const CONVERSATION_DIALOG = { RENAME: 'rename', DELETE: 'delete' } as const;
type ConversationDialog =
  (typeof CONVERSATION_DIALOG)[keyof typeof CONVERSATION_DIALOG];

type MenuProps = {
  chat: ChatController;
  session: ChatSession;
  notify(message: string): void;
  onNewChat?(): void;
};

export function ConversationMenu({
  chat,
  onNewChat,
  notify,
}: {
  chat: ChatController;
  onNewChat(): void;
  notify(message: string): void;
}) {
  const { sessions, activeId } = useSyncExternalStore(
    chat.subscribe,
    chat.getSnapshot,
  );
  const session = sessions.find((item) => item.id === activeId);
  if (!session) return null;
  return (
    <ConversationMenuHost
      {...{ chat, session, notify, onNewChat }}
      label="Conversation actions"
      className="preview-conversation-menu"
    />
  );
}

export function ConversationRowMenu({
  chat,
  session,
  notify,
}: {
  chat: ChatController;
  session: ChatSession;
  notify(message: string): void;
}) {
  return (
    <ConversationMenuHost
      {...{ chat, session, notify }}
      label={'Actions for ' + session.title}
      className="preview-chat-more"
    />
  );
}

function ConversationMenuHost({
  chat,
  session,
  notify,
  onNewChat,
  label,
  className,
}: MenuProps & { label: string; className: string }) {
  const [dialog, setDialog] = useState<ConversationDialog | null>(null);
  const [name, setName] = useState('');
  useEffect(() => {
    if (dialog === CONVERSATION_DIALOG.RENAME)
      document.getElementById(RENAME_INPUT_ID)?.focus();
  }, [dialog]);
  if (!session.messages.length) return null;
  const busy = !!session.run || !!session.paymentRun;
  const remove = () => {
    chat.deleteChat(session.id, crypto.randomUUID());
    setDialog(null);
    notify(
      'Conversation removed from the current view. Check the history save status for this device.',
    );
  };
  return (
    <>
      <ConversationActions
        {...{ chat, session, notify, onNewChat, label, className }}
        setName={setName}
        setDialog={setDialog}
      />
      <MotionPresence>
        {dialog === CONVERSATION_DIALOG.RENAME && (
          <RenameDialog
            name={name}
            setName={setName}
            close={() => setDialog(null)}
            save={(next) => {
              chat.renameChat(session.id, next);
              notify('Conversation renamed');
            }}
          />
        )}
        {dialog === CONVERSATION_DIALOG.DELETE && (
          <DeleteDialog
            title={session.title}
            busy={busy}
            close={() => setDialog(null)}
            remove={remove}
          />
        )}
      </MotionPresence>
    </>
  );
}

function ConversationActions({
  label,
  className,
  ...items
}: MenuProps & {
  label: string;
  className: string;
  setName(name: string): void;
  setDialog(dialog: ConversationDialog): void;
}) {
  return (
    <Dropdown
      label={label}
      iconOnly
      className={className}
      panelClassName="preview-conversation-panel"
      trigger={<DotsThree size={16} weight="bold" aria-hidden="true" />}
    >
      {(close) => <ConversationItems {...items} close={close} />}
    </Dropdown>
  );
}

function ConversationItems({
  chat,
  session,
  notify,
  onNewChat,
  close,
  setName,
  setDialog,
}: MenuProps & {
  close(): void;
  setName(name: string): void;
  setDialog(dialog: ConversationDialog): void;
}) {
  const { title, pinned } = session;
  return (
    <>
      {onNewChat && (
        <MenuItem
          label="New chat"
          leading={<Plus size={16} aria-hidden="true" />}
          onClick={() => {
            close();
            onNewChat();
            document
              .querySelector<HTMLTextAreaElement>('.composer textarea')
              ?.focus();
          }}
        />
      )}
      <MenuItem
        label={pinned ? 'Unpin' : 'Pin'}
        leading={<PushPin size={16} aria-hidden="true" />}
        onClick={() => {
          chat.pinChat(session.id, !pinned);
          close();
        }}
      />
      <MenuItem
        label="Rename…"
        leading={<PencilSimple size={16} aria-hidden="true" />}
        onClick={() => {
          setName(title);
          setDialog(CONVERSATION_DIALOG.RENAME);
          close();
        }}
      />
      <MenuItem
        label="Copy as Markdown"
        leading={<Copy size={16} aria-hidden="true" />}
        onClick={() => {
          copyConversation(session, notify);
          close();
        }}
      />
      <MenuItem
        disabled={!!session.run || !!session.paymentRun}
        label="Delete…"
        leading={<Trash size={16} aria-hidden="true" />}
        onClick={() => {
          setDialog(CONVERSATION_DIALOG.DELETE);
          close();
        }}
      />
    </>
  );
}

function copyConversation(
  session: ChatSession,
  notify: (message: string) => void,
) {
  const text = conversationMarkdown(session.title, session.messages);
  void navigator.clipboard
    .writeText(text)
    .then(() => notify('Copied as Markdown'))
    .catch(() => undefined);
}

function DeleteDialog({
  title,
  busy,
  close,
  remove,
}: {
  title: string;
  busy: boolean;
  close(): void;
  remove(): void;
}) {
  return (
    <Modal
      title="Delete conversation?"
      description={
        '"' +
        title +
        '" will be removed from your conversation history when it is saved.'
      }
      size="sm"
      close={close}
    >
      <FormActions>
        <Button onClick={close}>Cancel</Button>
        <Button
          variant={BUTTON_VARIANT.DANGER}
          disabled={busy}
          onClick={remove}
        >
          Delete
        </Button>
      </FormActions>
    </Modal>
  );
}

function RenameDialog({
  name,
  setName,
  close,
  save,
}: {
  name: string;
  setName(name: string): void;
  close(): void;
  save(name: string): void;
}) {
  return (
    <Modal title="Rename conversation" size="sm" close={close}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          const next = name.trim();
          if (next) save(next);
          close();
        }}
      >
        <FormField label="Name" htmlFor={RENAME_INPUT_ID}>
          <FormInput
            id={RENAME_INPUT_ID}
            value={name}
            maxLength={80}
            autoFocus
            onChange={(event) => setName(event.target.value)}
          />
        </FormField>
        <FormActions>
          <Button type="button" onClick={close}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant={BUTTON_VARIANT.PRIMARY}
            disabled={!name.trim()}
          >
            Save
          </Button>
        </FormActions>
      </form>
    </Modal>
  );
}
