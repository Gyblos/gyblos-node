import type {
  ArchivedConversation,
  ArchivedMessage,
  ChatArchive,
} from './chat-archive-model';

export type CanonicalMessageData = {
  value: ArchivedMessage;
  bytes: number;
  characters: number;
};
export type CanonicalMessage = CanonicalMessageData & { json: string };
export type CanonicalConversationData<
  Message extends CanonicalMessageData = CanonicalMessage,
> = {
  value: ArchivedConversation;
  messages: Message[];
  prefix: string;
  prefixBytes: number;
  bytes: number;
  characters: number;
  pinned: boolean;
};
export type CanonicalConversation = CanonicalConversationData<CanonicalMessage>;
export type CanonicalArchiveData<
  Message extends CanonicalMessageData = CanonicalMessage,
> = {
  value: ChatArchive;
  sessions: CanonicalConversationData<Message>[];
  bytes: number;
};
export type CanonicalArchive = CanonicalArchiveData<CanonicalMessage>;

const textEncoder = new TextEncoder();

function utf8Bytes(value: string) {
  return textEncoder.encode(value).byteLength;
}
function measuredMessage(value: ArchivedMessage, json: string) {
  return {
    value,
    bytes: utf8Bytes(json),
    characters: value.text.length,
  };
}
export function measureCanonicalMessage(
  value: ArchivedMessage,
): CanonicalMessageData {
  return measuredMessage(value, JSON.stringify(value));
}
export function canonicalMessage(value: ArchivedMessage): CanonicalMessage {
  const json = JSON.stringify(value);
  return { ...measuredMessage(value, json), json };
}
function conversationPrefix(value: ArchivedConversation) {
  return `{"id":${JSON.stringify(value.id)},"title":${JSON.stringify(
    value.title,
  )},"draft":${JSON.stringify(value.draft)},"messages":[`;
}
export function canonicalConversation<
  Message extends CanonicalMessageData = CanonicalMessage,
>(
  value: ArchivedConversation,
  messages: Message[],
): CanonicalConversationData<Message> {
  const prefix = conversationPrefix(value);
  const prefixBytes = utf8Bytes(prefix);
  return {
    value,
    messages,
    prefix,
    prefixBytes,
    bytes: conversationByteLength(
      prefixBytes,
      messages,
      value.pinned === true,
      true,
    ),
    characters:
      value.title.length +
      value.draft.length +
      messages.reduce((total, message) => total + message.characters, 0),
    pinned: value.pinned === true,
  };
}
export function replaceCanonicalConversation<
  Message extends CanonicalMessageData = CanonicalMessage,
>(
  previous: CanonicalConversationData<Message>,
  value: ArchivedConversation,
  messages: Message[],
  changed: readonly number[],
): CanonicalConversationData<Message> {
  if (previous.messages.length !== messages.length)
    return canonicalConversation(value, messages);
  const prefix = conversationPrefix(value);
  const prefixBytes = utf8Bytes(prefix);
  const previousSuffixBytes = utf8Bytes(
    conversationSuffix({ pinned: previous.pinned }, true),
  );
  const suffixBytes = utf8Bytes(
    conversationSuffix({ pinned: value.pinned === true }, true),
  );
  let bytes =
    previous.bytes -
    previous.prefixBytes -
    previousSuffixBytes +
    prefixBytes +
    suffixBytes;
  let characters =
    previous.characters +
    value.title.length -
    previous.value.title.length +
    value.draft.length -
    previous.value.draft.length;
  for (const index of changed) {
    const before = previous.messages[index]!;
    const after = messages[index]!;
    bytes += after.bytes - before.bytes;
    characters += after.characters - before.characters;
  }
  return {
    value,
    messages,
    prefix,
    prefixBytes,
    bytes,
    characters,
    pinned: value.pinned === true,
  };
}
function conversationSuffix(
  conversation: { pinned: boolean },
  includePinned: boolean,
) {
  return `]${includePinned && conversation.pinned ? ',"pinned":true' : ''}}`;
}
function conversationByteLength<Message extends CanonicalMessageData>(
  prefixBytes: number,
  messages: readonly Message[],
  pinned: boolean,
  includePinned: boolean,
) {
  let bytes =
    prefixBytes + utf8Bytes(conversationSuffix({ pinned }, includePinned));
  for (const message of messages) bytes += message.bytes;
  if (messages.length > 1) bytes += messages.length - 1;
  return bytes;
}
function archivePrefix(value: ChatArchive) {
  return `{"version":${JSON.stringify(value.version)},"activeId":${JSON.stringify(
    value.activeId,
  )},"sessions":[`;
}
function archiveByteLength<Message extends CanonicalMessageData>(
  value: ChatArchive,
  sessions: CanonicalConversationData<Message>[],
) {
  let bytes = utf8Bytes(archivePrefix(value)) + utf8Bytes(']}');
  for (const session of sessions) bytes += session.bytes;
  if (sessions.length > 1) bytes += sessions.length - 1;
  return bytes;
}
export function serializeCanonicalArchive(
  archive: CanonicalArchive,
  includePinned: (session: ArchivedConversation) => boolean = () => true,
) {
  const parts = [archivePrefix(archive.value)];
  archive.sessions.forEach((session, sessionIndex) => {
    if (sessionIndex) parts.push(',');
    parts.push(session.prefix);
    session.messages.forEach((message, messageIndex) => {
      if (messageIndex) parts.push(',');
      parts.push(message.json);
    });
    parts.push(conversationSuffix(session, includePinned(session.value)));
  });
  parts.push(']}');
  return parts.join('');
}
export function canonicalArchive<
  Message extends CanonicalMessageData = CanonicalMessage,
>(
  value: ChatArchive,
  sessions: CanonicalConversationData<Message>[],
): CanonicalArchiveData<Message> {
  return {
    value,
    sessions,
    bytes: archiveByteLength(value, sessions),
  };
}
export function canonicalizeChatArchive(
  archive: ChatArchive,
): CanonicalArchive {
  return canonicalArchive(
    archive,
    archive.sessions.map((session) =>
      canonicalConversation(
        session,
        session.messages.map((message) => canonicalMessage(message)),
      ),
    ),
  );
}
