// Bounded local conversation data only; excludes execution, credentials and payment authority.
import { BUYER_API, buyerAtomic } from '@gyblos/protocol/buyer-api';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';

import { isSellerLabel } from './catalog/model';
import {
  CHAT_FAILURE,
  CHAT_STORAGE,
  chatFailureReason,
  PAYMENT_METHOD,
  type PaymentMethod,
} from './constants';
import { parseResponseMetrics } from './response-metrics';
import { modelArtwork } from './ui/announced-models';
import {
  createSession,
  type ChatMessage,
  type ChatSession,
  type ChatSnapshot,
} from './ui/chat-state';
import { CHAT_ROLE, MESSAGE_STATE, TOOLS } from './ui/constants';
import type { ChatModel } from './ui/model-types';

export {
  CHAT_FAILURE,
  CHAT_STORAGE,
  CHAT_STORAGE_STATE,
  type ChatArchiveState,
} from './constants';
export type ArchivedMessage = Omit<ChatMessage, 'model' | 'activity'> & {
  model: Omit<ChatModel, 'image'>;
};
export type ArchivedConversation = Pick<
  ChatSession,
  'id' | 'title' | 'draft' | 'pinned'
> & { messages: ArchivedMessage[] };
export type ChatArchive = {
  version: typeof CHAT_STORAGE.VERSION;
  activeId: string;
  sessions: ArchivedConversation[];
};
export type ChatArchiveStatus = {
  pinsUnavailable?: boolean;
  available: boolean;
  generation: number;
  savedSequence: number;
};
export type ChatArchiveLoad = ChatArchiveStatus & {
  archive: ChatArchive | null;
};
export type ChatArchiveSave = {
  generation: number;
  sequence: number;
  archive: ChatArchive;
};
export function unavailableChatArchive(): ChatArchiveStatus {
  return { available: false, generation: 0, savedSequence: 0 };
}
function object(
  value: unknown,
  keys: string,
  optional: readonly string[] = [],
): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = Object.fromEntries(Object.entries(value));
  const required = Object.keys(item).filter((key) => !optional.includes(key));
  return required.sort().join(',') === keys ? item : null;
}
function text(
  value: unknown,
  max: number = CHAT_STORAGE.MAX_TEXT_CHARACTERS,
): value is string {
  return typeof value === 'string' && value.length <= max;
}
function id(value: unknown): value is string {
  return typeof value === 'string' && CHAT_STORAGE.ID_PATTERN.test(value);
}
function sessionId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    CHAT_STORAGE.PAYMENT_SESSION_ID_PATTERN.test(value)
  );
}
function integer(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function parseModel(value: unknown): Omit<ChatModel, 'image'> | null {
  const item = object(value, 'free,id,name');
  return item &&
    text(item.id, CHAT_STORAGE.MAX_MODEL_CHARACTERS) &&
    text(item.name, CHAT_STORAGE.MAX_MODEL_CHARACTERS) &&
    typeof item.free === 'boolean'
    ? { id: item.id, name: item.name, free: item.free }
    : null;
}
function unsupportedPaymentMethodMessage(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    'paymentMethod' in value &&
    typeof value.paymentMethod === 'string' &&
    !Object.values(PAYMENT_METHOD).some(
      (entry) => entry === value.paymentMethod,
    )
  );
}
export function hasUnsupportedPaymentMethodMessages(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || !('sessions' in value))
    return false;
  const sessions: unknown = value.sessions;
  if (!Array.isArray(sessions)) return false;
  return sessions.some(
    (session) =>
      typeof session === 'object' &&
      session !== null &&
      'messages' in session &&
      Array.isArray(session.messages) &&
      session.messages.some(unsupportedPaymentMethodMessage),
  );
}
function parseMessage(value: unknown): ArchivedMessage | null {
  const item = object(
    value,
    'id,model,paymentMethod,role,sentAt,state,text,tools',
    [
      'continuedDepositAtomic',
      'failureReason',
      'metrics',
      'paymentSessionId',
      'reasoning',
      'seller',
    ],
  );
  if (!item) return null;
  const model = parseModel(item.model);
  const failureReason = chatFailureReason(item.failureReason);
  const metrics = parseResponseMetrics(item.metrics);
  const reasoning = Object.values(REASONING_LEVELS).find(
    (level) => level === item.reasoning,
  );
  const role = Object.values(CHAT_ROLE).find((entry) => entry === item.role);
  const state = Object.values(MESSAGE_STATE).find(
    (entry) => entry === item.state,
  );
  const method: PaymentMethod | undefined = Object.values(PAYMENT_METHOD).find(
    (entry) => entry === item.paymentMethod,
  );
  const paymentId =
    sessionId(item.paymentSessionId) ||
    (method === PAYMENT_METHOD.USDC &&
      typeof item.paymentSessionId === 'string' &&
      BUYER_API.POLICY_PATTERN.test(item.paymentSessionId));
  if (
    !id(item.id) ||
    !model ||
    !role ||
    !state ||
    !method ||
    ('failureReason' in item &&
      (!failureReason ||
        role !== CHAT_ROLE.ASSISTANT ||
        (state !== MESSAGE_STATE.FAILED && state !== MESSAGE_STATE.STOPPED))) ||
    ('metrics' in item && (!metrics || role !== CHAT_ROLE.ASSISTANT)) ||
    ('reasoning' in item && !reasoning) ||
    ('seller' in item &&
      (!isSellerLabel(item.seller) || role !== CHAT_ROLE.ASSISTANT)) ||
    ('continuedDepositAtomic' in item &&
      (!buyerAtomic(item.continuedDepositAtomic) ||
        item.continuedDepositAtomic === '0' ||
        !('seller' in item) ||
        state !== MESSAGE_STATE.COMPLETE)) ||
    !text(item.text) ||
    !Array.isArray(item.tools) ||
    item.tools.length > TOOLS.length ||
    (item.sentAt !== null &&
      (!integer(item.sentAt) ||
        !Number.isFinite(new Date(item.sentAt).getTime()))) ||
    ('paymentSessionId' in item && !paymentId)
  )
    return null;
  const tools: ChatMessage['tools'] = [];
  for (const tool of item.tools) {
    const found = TOOLS.find((entry) => entry.id === tool);
    if (!found || tools.includes(found.id)) return null;
    tools.push(found.id);
  }
  return {
    id: item.id,
    role,
    state,
    text: item.text,
    model,
    tools,
    paymentMethod: method,
    sentAt: item.sentAt,
    ...(failureReason && { failureReason }),
    ...(metrics ? { metrics } : {}),
    ...(reasoning ? { reasoning } : {}),
    ...(isSellerLabel(item.seller) && { seller: item.seller }),
    ...(buyerAtomic(item.continuedDepositAtomic) && {
      continuedDepositAtomic: item.continuedDepositAtomic,
    }),
    ...(paymentId && typeof item.paymentSessionId === 'string'
      ? { paymentSessionId: item.paymentSessionId }
      : {}),
  };
}
function parseConversation(value: unknown): ArchivedConversation | null {
  const item =
    object(value, 'draft,id,messages,title') ??
    object(value, 'draft,id,messages,pinned,title');
  if (
    !item ||
    !id(item.id) ||
    (Object.hasOwn(item, 'pinned') && item.pinned !== true) ||
    !text(item.title, CHAT_STORAGE.MAX_TITLE_CHARACTERS) ||
    !text(item.draft) ||
    !Array.isArray(item.messages) ||
    item.messages.length > CHAT_STORAGE.MAX_MESSAGES
  )
    return null;
  const messages: ArchivedMessage[] = [];
  for (const value of item.messages) {
    if (unsupportedPaymentMethodMessage(value)) continue;
    const message = parseMessage(value);
    if (!message || messages.some((entry) => entry.id === message.id))
      return null;
    messages.push(message);
  }
  return {
    id: item.id,
    title: item.title,
    draft: item.draft,
    messages,
    ...(item.pinned === true && { pinned: true }),
  };
}
export function parseChatArchive(value: unknown): ChatArchive | null {
  const item = object(value, 'activeId,sessions,version');
  if (
    !item ||
    item.version !== CHAT_STORAGE.VERSION ||
    !id(item.activeId) ||
    !Array.isArray(item.sessions) ||
    item.sessions.length === 0 ||
    item.sessions.length > CHAT_STORAGE.MAX_CONVERSATIONS
  )
    return null;
  const sessions: ArchivedConversation[] = [];
  let characters = 0;
  let messages = 0;
  for (const value of item.sessions) {
    if (
      typeof value === 'object' &&
      value !== null &&
      'messages' in value &&
      Array.isArray(value.messages)
    ) {
      messages += value.messages.length;
      if (messages > CHAT_STORAGE.MAX_MESSAGES) return null;
    }
    const session = parseConversation(value);
    if (!session || sessions.some((entry) => entry.id === session.id))
      return null;
    characters +=
      session.draft.length +
      session.title.length +
      session.messages.reduce(
        (total, message) => total + message.text.length,
        0,
      );
    if (
      characters > CHAT_STORAGE.MAX_BYTES ||
      messages > CHAT_STORAGE.MAX_MESSAGES
    )
      return null;
    sessions.push(session);
  }
  if (!sessions.some((session) => session.id === item.activeId)) return null;
  const archive: ChatArchive = {
    version: CHAT_STORAGE.VERSION,
    activeId: item.activeId,
    sessions,
  };
  return new TextEncoder().encode(JSON.stringify(archive)).byteLength <=
    CHAT_STORAGE.MAX_BYTES
    ? archive
    : null;
}
export function projectChatArchive(snapshot: ChatSnapshot): ChatArchive | null {
  return parseChatArchive({
    version: CHAT_STORAGE.VERSION,
    activeId: snapshot.activeId,
    sessions: snapshot.sessions.map((session) => ({
      id: session.id,
      title: session.title,
      ...(session.pinned && { pinned: true }),
      draft: session.draft,
      messages: session.messages.map(({ activity: _activity, ...message }) => ({
        ...message,
        model: {
          id: message.model.id,
          name: message.model.name,
          free: message.model.free,
        },
      })),
    })),
  });
}
export function restoreChatArchive(archive: ChatArchive): ChatSnapshot {
  return {
    activeId: archive.activeId,
    sessions: archive.sessions.map((session) => ({
      ...createSession(session.id),
      ...session,
      ...(session.messages.some(
        (message) => message.state === MESSAGE_STATE.PENDING,
      ) && {
        notice:
          'A response was interrupted. Review its payment status before sending again.',
        noticeIsTurnFailure: true,
      }),
      messages: session.messages.map((message) => ({
        ...message,
        ...(message.state === MESSAGE_STATE.PENDING &&
          message.role === CHAT_ROLE.ASSISTANT && {
            failureReason: CHAT_FAILURE.INTERRUPTED,
          }),
        state:
          message.state === MESSAGE_STATE.PENDING
            ? MESSAGE_STATE.STOPPED
            : message.state,
        model: { ...message.model, image: modelArtwork(message.model.id) },
      })),
    })),
  };
}
export function parseChatArchiveSave(value: unknown): ChatArchiveSave | null {
  const item = object(value, 'archive,generation,sequence');
  if (
    !item ||
    !integer(item.generation) ||
    item.generation === 0 ||
    !integer(item.sequence) ||
    item.sequence === 0
  )
    return null;
  const archive = parseChatArchive(item.archive);
  return archive
    ? { generation: item.generation, sequence: item.sequence, archive }
    : null;
}
export function parseChatArchiveStatus(value: unknown): ChatArchiveStatus {
  const item =
    object(value, 'available,generation,savedSequence') ??
    object(value, 'available,generation,pinsUnavailable,savedSequence');
  return item &&
    (item.pinsUnavailable === undefined || item.pinsUnavailable === true) &&
    typeof item.available === 'boolean' &&
    (!item.available || (integer(item.generation) && item.generation > 0)) &&
    integer(item.generation) &&
    integer(item.savedSequence)
    ? {
        available: item.available,
        generation: item.generation,
        savedSequence: item.savedSequence,
        ...(item.pinsUnavailable === true && { pinsUnavailable: true }),
      }
    : unavailableChatArchive();
}
export function parseChatArchiveLoad(value: unknown): ChatArchiveLoad {
  const item =
    object(value, 'archive,available,generation,savedSequence') ??
    object(value, 'archive,available,generation,pinsUnavailable,savedSequence');
  if (!item) return { ...unavailableChatArchive(), archive: null };
  const status = parseChatArchiveStatus({
    available: item.available,
    generation: item.generation,
    savedSequence: item.savedSequence,
    ...(Object.hasOwn(item, 'pinsUnavailable') && {
      pinsUnavailable: item.pinsUnavailable,
    }),
  });
  const archive = item.archive === null ? null : parseChatArchive(item.archive);
  if (item.archive !== null && !archive)
    return { ...unavailableChatArchive(), archive: null };
  return { ...status, archive };
}

export interface ChatArchivePort {
  load(): Promise<ChatArchiveLoad>;
  save(request: ChatArchiveSave): Promise<ChatArchiveStatus>;
  status(): Promise<ChatArchiveStatus>;
}
