import type { KeyedConversation } from './chat-archive-cache';
import {
  canonicalArchive,
  canonicalConversation,
  measureCanonicalMessage,
  type CanonicalMessageData,
} from './chat-archive-canonical';
import {
  parseChatArchiveConversationFields,
  parseChatArchiveMessage,
  unsupportedPaymentMethodMessage,
  type ArchivedConversation,
  type ArchivedMessage,
  type ChatArchive,
} from './chat-archive-model';
import type {
  ChatArchiveSave,
  ChatArchiveSaveMessage,
} from './chat-archive-save';
import { CHAT_STORAGE } from './constants';
import type { ChatMessage, ChatSession, ChatSnapshot } from './ui/chat-state';

type EncodedMessage = {
  key: string;
  canonical: CanonicalMessageData;
};
export type EncodedChatArchive = {
  request: ChatArchiveSave;
  changed: boolean;
};

function freezeMessage(value: ChatMessage, seen: WeakSet<object>) {
  if (seen.has(value)) return;
  seen.add(value);
  Object.freeze(value);
  Object.freeze(value.model);
  Object.freeze(value.tools);
  if (value.metrics) {
    Object.freeze(value.metrics);
    if (value.metrics.cost) Object.freeze(value.metrics.cost);
  }
}
function freezeSession(value: ChatSession, seen: WeakSet<object>) {
  if (seen.has(value)) return;
  seen.add(value);
  Object.freeze(value);
  Object.freeze(value.messages);
  for (const message of value.messages) freezeMessage(message, seen);
}
function projectMessage(message: ChatMessage) {
  const { activity: _activity, ...archived } = message;
  return {
    ...archived,
    model: {
      id: message.model.id,
      name: message.model.name,
      free: message.model.free,
    },
  };
}
function sameMessages(
  left: readonly CanonicalMessageData[],
  right: readonly CanonicalMessageData[],
) {
  return (
    left.length === right.length &&
    left.every((message, index) => message === right[index])
  );
}

export class ChatArchiveEncoder {
  private nextMessage = 0;
  private nextConversation = 0;
  private readonly frozen = new WeakSet<object>();
  private readonly messages = new WeakMap<ChatMessage, EncodedMessage>();
  private readonly conversations = new WeakMap<
    ChatSession,
    KeyedConversation<CanonicalMessageData>
  >();
  private readonly latest = new Map<
    string,
    KeyedConversation<CanonicalMessageData>
  >();
  private readonly submittedMessages = new Map<string, number>();
  private readonly submittedConversations = new Set<string>();
  private last = '';

  encode(
    snapshot: ChatSnapshot,
    generation: number,
    sequence: number,
  ): EncodedChatArchive | null {
    if (
      snapshot.sessions.length === 0 ||
      snapshot.sessions.length > CHAT_STORAGE.MAX_CONVERSATIONS
    )
      return null;
    const canonicalSessions: KeyedConversation<CanonicalMessageData>[] = [];
    const entries: ChatArchiveSave['archive']['sessions'] = [];
    const sessionIds = new Set<string>();
    const emittedMessages = new Set<string>();
    let messageCount = 0;
    let characters = 0;
    for (const session of snapshot.sessions) {
      const conversation = this.conversation(session);
      if (!conversation || sessionIds.has(session.id)) return null;
      sessionIds.add(session.id);
      messageCount += session.messages.length;
      if (messageCount > CHAT_STORAGE.MAX_MESSAGES) return null;
      characters += conversation.canonical.characters;
      if (characters > CHAT_STORAGE.MAX_BYTES) return null;
      canonicalSessions.push(conversation);
      entries.push(this.conversationEntry(conversation, emittedMessages));
    }
    if (!sessionIds.has(snapshot.activeId)) return null;
    const archive: ChatArchive = {
      version: CHAT_STORAGE.VERSION,
      activeId: snapshot.activeId,
      sessions: canonicalSessions.map((session) => session.canonical.value),
    };
    const canonical = canonicalArchive(
      archive,
      canonicalSessions.map((session) => session.canonical),
    );
    if (canonical.bytes > CHAT_STORAGE.MAX_BYTES) return null;
    const signature = [
      snapshot.activeId,
      ...canonicalSessions.map((session) => session.key),
    ].join('\n');
    const changed = signature !== this.last;
    this.last = signature;
    const removed = new Set(this.latest.keys());
    for (const conversation of canonicalSessions) {
      const id = conversation.canonical.value.id;
      const previous = this.latest.get(id);
      if (previous?.key !== conversation.key) {
        if (previous) this.removeSubmitted(previous);
        this.addSubmitted(conversation);
        this.latest.set(id, conversation);
      }
      removed.delete(id);
    }
    for (const id of removed) {
      const previous = this.latest.get(id);
      if (previous) this.removeSubmitted(previous);
      this.latest.delete(id);
    }
    return {
      changed,
      request: {
        generation,
        sequence,
        archive: {
          version: CHAT_STORAGE.VERSION,
          activeId: snapshot.activeId,
          sessions: entries,
        },
      },
    };
  }
  private addSubmitted(conversation: KeyedConversation<CanonicalMessageData>) {
    this.submittedConversations.add(conversation.key);
    for (const key of conversation.messageKeys)
      this.submittedMessages.set(
        key,
        (this.submittedMessages.get(key) ?? 0) + 1,
      );
  }
  private removeSubmitted(
    conversation: KeyedConversation<CanonicalMessageData>,
  ) {
    this.submittedConversations.delete(conversation.key);
    for (const key of conversation.messageKeys) {
      const count = (this.submittedMessages.get(key) ?? 1) - 1;
      if (count) this.submittedMessages.set(key, count);
      else this.submittedMessages.delete(key);
    }
  }
  private message(value: ChatMessage): EncodedMessage | null {
    const cached = this.messages.get(value);
    if (cached) return cached;
    const archived = parseChatArchiveMessage(projectMessage(value));
    if (!archived) return null;
    const encoded = {
      key: `m${this.nextMessage++}`,
      canonical: measureCanonicalMessage(archived),
    };
    this.messages.set(value, encoded);
    return encoded;
  }
  private conversation(
    session: ChatSession,
  ): KeyedConversation<CanonicalMessageData> | null {
    freezeSession(session, this.frozen);
    const cached = this.conversations.get(session);
    if (cached) return cached;
    const fields = parseChatArchiveConversationFields({
      id: session.id,
      title: session.title,
      draft: session.draft,
      messages: session.messages,
      ...(session.pinned && { pinned: true }),
    });
    if (!fields) return null;
    const messages: EncodedMessage[] = [];
    const messageIds = new Set<string>();
    for (const value of session.messages) {
      if (unsupportedPaymentMethodMessage(value)) continue;
      const message = this.message(value);
      if (!message || messageIds.has(message.canonical.value.id)) return null;
      messageIds.add(message.canonical.value.id);
      messages.push(message);
    }
    const archivedMessages: ArchivedMessage[] = messages.map(
      (message) => message.canonical.value,
    );
    const value: ArchivedConversation = {
      id: fields.id,
      title: fields.title,
      draft: fields.draft,
      messages: archivedMessages,
      ...(fields.pinned === true && { pinned: true }),
    };
    const canonicalMessages = messages.map((message) => message.canonical);
    const previous = this.latest.get(value.id);
    let encoded: KeyedConversation<CanonicalMessageData>;
    if (
      previous &&
      previous.canonical.value.title === value.title &&
      previous.canonical.value.draft === value.draft &&
      previous.canonical.pinned === (value.pinned === true) &&
      sameMessages(previous.canonical.messages, canonicalMessages)
    ) {
      encoded = previous;
    } else {
      encoded = {
        key: `s${this.nextConversation++}`,
        canonical: canonicalConversation(value, canonicalMessages),
        messageKeys: messages.map((message) => message.key),
      };
    }
    this.conversations.set(session, encoded);
    return encoded;
  }
  private conversationEntry(
    conversation: KeyedConversation<CanonicalMessageData>,
    emittedMessages: Set<string>,
  ) {
    if (this.submittedConversations.has(conversation.key))
      return { cacheKey: conversation.key };
    const messages: ChatArchiveSaveMessage[] = conversation.messageKeys.map(
      (key, index) => {
        if (this.submittedMessages.has(key) || emittedMessages.has(key))
          return { cacheKey: key };
        emittedMessages.add(key);
        return {
          cacheKey: key,
          value: conversation.canonical.messages[index]!.value,
        };
      },
    );
    return {
      cacheKey: conversation.key,
      value: {
        id: conversation.canonical.value.id,
        title: conversation.canonical.value.title,
        draft: conversation.canonical.value.draft,
        messages,
        ...(conversation.canonical.pinned && { pinned: true }),
      },
    };
  }
}
