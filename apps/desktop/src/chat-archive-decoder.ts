import {
  exactObject,
  parseCacheEntry,
  type KeyedConversation,
} from './chat-archive-cache';
import {
  canonicalArchive,
  canonicalConversation,
  canonicalMessage,
  type CanonicalArchive,
  type CanonicalMessage,
} from './chat-archive-canonical';
import {
  parseChatArchiveConversationFields,
  parseChatArchiveMessage,
  unsupportedPaymentMethodMessage,
  type ArchivedConversation,
  type ChatArchive,
} from './chat-archive-model';
import { CHAT_STORAGE } from './constants';

type KeyedMessage = { key: string; canonical: CanonicalMessage };
type MessageResolution = KeyedMessage | { unsupported: true } | null;
type ConversationResolution = {
  keyed: KeyedConversation;
  rawMessages: number;
};
export type DecodedChatArchiveSave = {
  generation: number;
  sequence: number;
  archive: ChatArchive;
  canonical: CanonicalArchive;
  sessions: KeyedConversation[];
};

function integer(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function id(value: unknown): value is string {
  return typeof value === 'string' && CHAT_STORAGE.ID_PATTERN.test(value);
}

export class ChatArchiveSaveDecoder {
  private messages = new Map<string, CanonicalMessage>();
  private messageReferences = new Map<string, number>();
  private conversations = new Map<string, KeyedConversation>();

  reset() {
    this.messages.clear();
    this.messageReferences.clear();
    this.conversations.clear();
  }
  accept(decoded: DecodedChatArchiveSave) {
    const next = new Set(decoded.sessions.map((session) => session.key));
    for (const [key, conversation] of this.conversations)
      if (!next.has(key)) this.removeConversation(key, conversation);
    for (const conversation of decoded.sessions)
      if (!this.conversations.has(conversation.key))
        this.addConversation(conversation);
  }
  private addConversation(conversation: KeyedConversation) {
    this.conversations.set(conversation.key, conversation);
    conversation.messageKeys.forEach((key, index) => {
      const message = conversation.canonical.messages[index];
      if (!message) return;
      this.messages.set(key, message);
      this.messageReferences.set(
        key,
        (this.messageReferences.get(key) ?? 0) + 1,
      );
    });
  }
  private removeConversation(key: string, conversation: KeyedConversation) {
    this.conversations.delete(key);
    for (const messageKey of conversation.messageKeys) {
      const count = (this.messageReferences.get(messageKey) ?? 1) - 1;
      if (count) this.messageReferences.set(messageKey, count);
      else {
        this.messageReferences.delete(messageKey);
        this.messages.delete(messageKey);
      }
    }
  }
  decode(value: unknown): DecodedChatArchiveSave | null {
    const item = exactObject(value, 'archive,generation,sequence');
    if (
      !item ||
      !integer(item.generation) ||
      item.generation === 0 ||
      !integer(item.sequence) ||
      item.sequence === 0
    )
      return null;
    const input = exactObject(item.archive, 'activeId,sessions,version');
    if (
      !input ||
      input.version !== CHAT_STORAGE.VERSION ||
      !id(input.activeId) ||
      !Array.isArray(input.sessions) ||
      input.sessions.length === 0 ||
      input.sessions.length > CHAT_STORAGE.MAX_CONVERSATIONS
    )
      return null;
    const decodedMessages = new Map<string, CanonicalMessage>();
    const decodedConversations = new Map<string, KeyedConversation>();
    const sessions: KeyedConversation[] = [];
    const sessionIds = new Set<string>();
    let rawMessages = 0;
    let characters = 0;
    for (const value of input.sessions) {
      const resolved = this.conversation(
        value,
        decodedMessages,
        decodedConversations,
      );
      if (!resolved || sessionIds.has(resolved.keyed.canonical.value.id))
        return null;
      const session = resolved.keyed.canonical.value;
      sessionIds.add(session.id);
      rawMessages += resolved.rawMessages;
      if (rawMessages > CHAT_STORAGE.MAX_MESSAGES) return null;
      characters += resolved.keyed.canonical.characters;
      if (characters > CHAT_STORAGE.MAX_BYTES) return null;
      sessions.push(resolved.keyed);
    }
    if (!sessionIds.has(input.activeId)) return null;
    const archive: ChatArchive = {
      version: CHAT_STORAGE.VERSION,
      activeId: input.activeId,
      sessions: sessions.map((session) => session.canonical.value),
    };
    const canonical = canonicalArchive(
      archive,
      sessions.map((session) => session.canonical),
    );
    if (canonical.bytes > CHAT_STORAGE.MAX_BYTES) return null;
    return {
      generation: item.generation,
      sequence: item.sequence,
      archive,
      canonical,
      sessions,
    };
  }
  private message(
    value: unknown,
    decoded: Map<string, CanonicalMessage>,
  ): MessageResolution {
    const entry = parseCacheEntry(value);
    if (!entry) return null;
    if (!entry.full) {
      const canonical = this.messages.get(entry.key) ?? decoded.get(entry.key);
      return canonical ? { key: entry.key, canonical } : null;
    }
    if (this.messages.has(entry.key) || decoded.has(entry.key)) return null;
    if (unsupportedPaymentMethodMessage(entry.value))
      return { unsupported: true };
    const parsed = parseChatArchiveMessage(entry.value);
    if (!parsed) return null;
    const canonical = canonicalMessage(parsed);
    decoded.set(entry.key, canonical);
    return { key: entry.key, canonical };
  }
  private conversation(
    value: unknown,
    decodedMessages: Map<string, CanonicalMessage>,
    decodedConversations: Map<string, KeyedConversation>,
  ): ConversationResolution | null {
    const entry = parseCacheEntry(value);
    if (!entry) return null;
    if (!entry.full) {
      const keyed =
        this.conversations.get(entry.key) ??
        decodedConversations.get(entry.key);
      return keyed
        ? { keyed, rawMessages: keyed.canonical.messages.length }
        : null;
    }
    if (
      this.conversations.has(entry.key) ||
      decodedConversations.has(entry.key)
    )
      return null;
    const fields = parseChatArchiveConversationFields(entry.value);
    if (!fields) return null;
    const messages: KeyedMessage[] = [];
    const messageIds = new Set<string>();
    for (const compressed of fields.messages) {
      const resolved = this.message(compressed, decodedMessages);
      if (!resolved) return null;
      if ('unsupported' in resolved) continue;
      if (messageIds.has(resolved.canonical.value.id)) return null;
      messageIds.add(resolved.canonical.value.id);
      messages.push(resolved);
    }
    const conversation: ArchivedConversation = {
      id: fields.id,
      title: fields.title,
      draft: fields.draft,
      messages: messages.map((message) => message.canonical.value),
      ...(fields.pinned === true && { pinned: true }),
    };
    const keyed = {
      key: entry.key,
      canonical: canonicalConversation(
        conversation,
        messages.map((message) => message.canonical),
      ),
      messageKeys: messages.map((message) => message.key),
    };
    decodedConversations.set(entry.key, keyed);
    return { keyed, rawMessages: fields.messages.length };
  }
}
