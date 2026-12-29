import assert from 'node:assert/strict';

import { ChatArchiveEncoder } from '@gyblos/desktop/chat-archive-client';
import { ChatArchiveSaveDecoder } from '@gyblos/desktop/chat-archive-store';
import type {
  ChatMessage,
  ChatSession,
  ChatSnapshot,
} from '@gyblos/desktop/chat-state';

import { model } from './chat-archive-fixture';

export type DecodedArchiveSave = NonNullable<
  ReturnType<ChatArchiveSaveDecoder['decode']>
>;
export type DecodedConversation = DecodedArchiveSave['sessions'][number];
type CachedMessage = DecodedConversation['canonical']['messages'][number];
export type DecoderCacheState = {
  conversations: Map<string, DecodedConversation>;
  messages: Map<string, CachedMessage>;
  references: Map<string, number>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function isString(value: unknown): value is string {
  return typeof value === 'string';
}
function isNumber(value: unknown): value is number {
  return typeof value === 'number';
}
function isCachedMessage(value: unknown): value is CachedMessage {
  return (
    isRecord(value) &&
    isRecord(value.value) &&
    typeof value.bytes === 'number' &&
    typeof value.characters === 'number' &&
    typeof value.json === 'string'
  );
}
function isDecodedConversation(value: unknown): value is DecodedConversation {
  return (
    isRecord(value) &&
    typeof value.key === 'string' &&
    Array.isArray(value.messageKeys) &&
    value.messageKeys.every(isString) &&
    isRecord(value.canonical) &&
    Array.isArray(value.canonical.messages) &&
    value.canonical.messages.every(isCachedMessage)
  );
}
function typedMap<K, V>(
  value: unknown,
  key: (entry: unknown) => entry is K,
  entry: (value: unknown) => value is V,
  label: string,
) {
  if (!(value instanceof Map)) throw new Error(`${label}: not a Map`);
  const result = new Map<K, V>();
  for (const [mapKey, mapEntry] of value.entries()) {
    if (!key(mapKey)) throw new Error(`${label}: invalid key`);
    if (!entry(mapEntry)) throw new Error(`${label}: invalid entry`);
    result.set(mapKey, mapEntry);
  }
  return result;
}
function privateField(decoder: ChatArchiveSaveDecoder, name: string): unknown {
  const source: unknown = decoder;
  if (!source || typeof source !== 'object')
    throw new Error(`${name}: decoder is not an object`);
  if (!(name in source)) throw new Error(`${name}: missing private field`);
  const value: unknown = Reflect.get(source, name);
  return value;
}
export function emptyDecoderCacheState(): DecoderCacheState {
  return {
    conversations: new Map(),
    messages: new Map(),
    references: new Map(),
  };
}
export function readDecoderCache(decoder: ChatArchiveSaveDecoder) {
  return {
    conversations: typedMap(
      privateField(decoder, 'conversations'),
      isString,
      isDecodedConversation,
      'conversations',
    ),
    messages: typedMap(
      privateField(decoder, 'messages'),
      isString,
      isCachedMessage,
      'messages',
    ),
    references: typedMap(
      privateField(decoder, 'messageReferences'),
      isString,
      isNumber,
      'messageReferences',
    ),
  };
}
function addMessageReference(
  state: DecoderCacheState,
  key: string,
  canonical: CachedMessage,
) {
  state.messages.set(key, canonical);
  state.references.set(key, (state.references.get(key) ?? 0) + 1);
}
function removeMessageReference(state: DecoderCacheState, key: string) {
  const count = (state.references.get(key) ?? 1) - 1;
  if (count) state.references.set(key, count);
  else {
    state.references.delete(key);
    state.messages.delete(key);
  }
}
function addConversationReference(
  state: DecoderCacheState,
  conversation: DecodedConversation,
) {
  state.conversations.set(conversation.key, conversation);
  conversation.messageKeys.forEach((key, index) => {
    const message = conversation.canonical.messages[index];
    if (message) addMessageReference(state, key, message);
  });
}
function removeConversationReference(
  state: DecoderCacheState,
  key: string,
  conversation: DecodedConversation,
) {
  state.conversations.delete(key);
  for (const messageKey of conversation.messageKeys)
    removeMessageReference(state, messageKey);
}
export function acceptFullCacheState(
  state: DecoderCacheState,
  decoded: DecodedArchiveSave,
) {
  const next = new Set(decoded.sessions.map((session) => session.key));
  for (const [key, conversation] of state.conversations)
    if (!next.has(key)) removeConversationReference(state, key, conversation);
  for (const conversation of decoded.sessions)
    if (!state.conversations.has(conversation.key))
      addConversationReference(state, conversation);
}
function sortedKeys(map: ReadonlyMap<string, unknown>) {
  return [...map.keys()].sort();
}
function sortedReferences(state: DecoderCacheState) {
  return [...state.references.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  );
}
export function assertSameDecoderCache(
  decoder: ChatArchiveSaveDecoder,
  expected: DecoderCacheState,
  label: string,
) {
  const actual = readDecoderCache(decoder);
  assert.deepEqual(
    sortedKeys(actual.conversations),
    sortedKeys(expected.conversations),
    `${label}: conversation keys`,
  );
  assert.deepEqual(
    [...actual.references.entries()].sort(([left], [right]) =>
      left.localeCompare(right),
    ),
    sortedReferences(expected),
    `${label}: message references`,
  );
  assert.deepEqual(
    sortedKeys(actual.messages),
    sortedKeys(expected.messages),
    `${label}: canonical message keys`,
  );
  for (const [key, conversation] of expected.conversations)
    assert.equal(
      actual.conversations.get(key),
      conversation,
      `${label}: conversation ${key}`,
    );
  for (const [key, message] of expected.messages)
    assert.equal(
      actual.messages.get(key),
      message,
      `${label}: canonical message ${key}`,
    );
}
export function archiveDecoderMessage(
  id: string,
  text: string,
  role: ChatMessage['role'] = 'user',
): ChatMessage {
  return {
    id,
    role,
    state: 'complete',
    text,
    model,
    tools: [],
    paymentMethod: 'usdc',
    sentAt: 1,
  };
}
export function archiveDecoderSession(
  id: string,
  messages: ChatMessage[],
  title = `title ${id}`,
): ChatSession {
  return {
    id,
    title,
    draft: '',
    draftRevision: 0,
    notice: '',
    blocked: null,
    messages,
    run: null,
    paymentRun: null,
  };
}
export function updateArchiveSession(
  snapshot: ChatSnapshot,
  sessionIndex: number,
  patch: Partial<ChatSession>,
): ChatSnapshot {
  return {
    ...snapshot,
    sessions: snapshot.sessions.map((session, index) =>
      index === sessionIndex ? { ...session, ...patch } : session,
    ),
  };
}
export function replaceArchiveMessage(
  snapshot: ChatSnapshot,
  sessionIndex: number,
  messageIndex: number,
  patch: Partial<ChatMessage>,
): ChatSnapshot {
  const session = snapshot.sessions[sessionIndex];
  assert.ok(session);
  return updateArchiveSession(snapshot, sessionIndex, {
    messages: session.messages.map((message, index) =>
      index === messageIndex ? { ...message, ...patch } : message,
    ),
  });
}
export function archiveDecoderDifferential(initial: ChatSnapshot) {
  let snapshot = initial;
  let generation = 1;
  let sequence = 1;
  let lastEncoded: NonNullable<
    ReturnType<ChatArchiveEncoder['encode']>
  > | null = null;
  const encoder = new ChatArchiveEncoder();
  const decoder = new ChatArchiveSaveDecoder();
  const expected = emptyDecoderCacheState();
  function encode(label: string, next: ChatSnapshot) {
    const encoded = encoder.encode(next, generation, sequence);
    assert.ok(encoded, `${label}: encode rejected`);
    snapshot = next;
    sequence++;
    lastEncoded = encoded;
    return encoded;
  }
  function apply(label: string, next: ChatSnapshot) {
    const encoded = encode(label, next);
    if (!encoded.changed) {
      assertSameDecoderCache(decoder, expected, label);
      return { encoded, decoded: null };
    }
    const decoded = decoder.decode(encoded.request);
    assert.ok(decoded, `${label}: decode rejected`);
    decoder.accept(decoded);
    acceptFullCacheState(expected, decoded);
    assertSameDecoderCache(decoder, expected, label);
    return { encoded, decoded };
  }
  return {
    apply,
    decoder,
    expected,
    generation: () => generation,
    lastEncoded: () => lastEncoded,
    reset() {
      decoder.reset();
      expected.conversations.clear();
      expected.messages.clear();
      expected.references.clear();
      generation++;
      sequence = 1;
    },
    snapshot: () => snapshot,
  };
}
