import type { KeyedConversation } from './chat-archive-cache';
import {
  measureCanonicalMessage,
  replaceCanonicalConversation,
  type CanonicalMessageData,
} from './chat-archive-canonical';
import {
  parseChatArchiveMessage,
  unsupportedPaymentMethodMessage,
  type ArchivedConversation,
  type ArchivedMessage,
  type ChatArchiveConversationFields,
} from './chat-archive-model';
import type { ChatMessage, ChatSession } from './ui/chat-state';

export type EncodedMessage = {
  key: string;
  canonical: CanonicalMessageData;
};
export type EncoderConversation = KeyedConversation<CanonicalMessageData> & {
  orderedMessages: readonly EncodedMessage[];
  positionalSources?: readonly ChatMessage[];
  positionalFrom?: EncoderConversation;
  positionalChanged?: readonly number[];
};
type PositionalPlan = {
  index: number;
  source: ChatMessage;
  archived: ArchivedMessage;
  encoded?: EncodedMessage;
};
export type PositionalPositions = {
  readonly sources: readonly ChatMessage[];
  readonly changed: readonly number[];
};
export type PositionalConversationHooks = {
  cachedMessage(value: ChatMessage): EncodedMessage | undefined;
  projectMessage(value: ChatMessage): unknown;
  rememberMessage(value: ChatMessage, encoded: EncodedMessage): void;
  sameArchivedValue(left: unknown, right: unknown): boolean;
  nextMessageKey(): string;
  nextConversationKey(): string;
};

const POSITIONAL_UPDATE_LIMIT = 8;

export function encodedMessagesById(
  messages: readonly EncodedMessage[],
): ReadonlyMap<string, EncodedMessage> {
  return new Map(
    messages.map((message) => [message.canonical.value.id, message]),
  );
}
function positionalPlans(
  session: ChatSession,
  previous: EncoderConversation,
  changed: readonly number[],
  hooks: PositionalConversationHooks,
) {
  const plans: PositionalPlan[] = [];
  for (const index of changed) {
    const source = session.messages[index]!;
    if (!source || typeof source !== 'object') return undefined;
    const before = previous.orderedMessages[index]!;
    const cached = hooks.cachedMessage(source);
    if (cached) {
      if (cached.canonical.value.id !== before.canonical.value.id)
        return undefined;
      plans.push({
        index,
        source,
        archived: cached.canonical.value,
        encoded: cached,
      });
      continue;
    }
    if (unsupportedPaymentMethodMessage(source)) return undefined;
    const archived = parseChatArchiveMessage(hooks.projectMessage(source));
    if (!archived || archived.id !== before.canonical.value.id)
      return undefined;
    plans.push({
      index,
      source,
      archived,
      ...(hooks.sameArchivedValue(before.canonical.value, archived) && {
        encoded: before,
      }),
    });
  }
  return plans;
}
function unchangedConversation(
  previous: EncoderConversation,
  fields: ChatArchiveConversationFields,
  plans: readonly PositionalPlan[],
) {
  return (
    previous.canonical.value.title === fields.title &&
    previous.canonical.value.draft === fields.draft &&
    previous.canonical.pinned === (fields.pinned === true) &&
    plans.every((plan) => plan.encoded === previous.orderedMessages[plan.index])
  );
}
function allocateMessages(
  plans: readonly PositionalPlan[],
  hooks: PositionalConversationHooks,
) {
  for (const plan of plans) {
    if (!plan.encoded) {
      plan.encoded = {
        key: hooks.nextMessageKey(),
        canonical: measureCanonicalMessage(plan.archived),
      };
    }
    hooks.rememberMessage(plan.source, plan.encoded);
  }
}
function positionalValue(
  fields: ChatArchiveConversationFields,
  archivedMessages: ArchivedMessage[],
): ArchivedConversation {
  return {
    id: fields.id,
    title: fields.title,
    draft: fields.draft,
    messages: archivedMessages,
    ...(fields.pinned === true && { pinned: true }),
  };
}
export function encodePositionalConversation(
  session: ChatSession,
  fields: ChatArchiveConversationFields,
  previous: EncoderConversation,
  positions: PositionalPositions | undefined,
  hooks: PositionalConversationHooks,
): EncoderConversation | undefined {
  if (
    !positions ||
    positions.sources !== previous.positionalSources ||
    positions.sources.length !== session.messages.length ||
    positions.changed.length > POSITIONAL_UPDATE_LIMIT
  )
    return undefined;
  const changed = positions.changed;
  const plans = positionalPlans(session, previous, changed, hooks);
  if (!plans) return undefined;
  allocateMessages(plans, hooks);
  if (unchangedConversation(previous, fields, plans)) return previous;
  const messages = previous.orderedMessages.slice();
  const canonicalMessages = previous.canonical.messages.slice();
  const archivedMessages = previous.canonical.value.messages.slice();
  const messageKeys = previous.messageKeys.slice();
  for (const plan of plans) {
    const encoded = plan.encoded;
    if (!encoded) return undefined;
    messages[plan.index] = encoded;
    canonicalMessages[plan.index] = encoded.canonical;
    archivedMessages[plan.index] = plan.archived;
    messageKeys[plan.index] = encoded.key;
  }
  const canonical = replaceCanonicalConversation(
    previous.canonical,
    positionalValue(fields, archivedMessages),
    canonicalMessages,
    changed,
  );
  return {
    key: hooks.nextConversationKey(),
    canonical,
    messageKeys,
    orderedMessages: messages,
    positionalSources: session.messages,
    positionalFrom: previous,
    positionalChanged: changed,
  };
}
