// Pure conversation transitions for the desktop preview, independent of React/timers.
// Never makes inference, tool, payment or persistence calls.
import type { ReasoningLevel } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import type { ChannelContinued } from '../channel-settings';
import {
  CHAT_FAILURE,
  isUnchargedFailure,
  PAYMENT_METHOD,
  type ChatFailureReason,
  type PaymentMethod,
} from '../constants';
import { isNotSentReason } from '../never-sent';
import { observedResponse, type ResponseMetrics } from '../response-metrics';
import { chargeCost } from '../x402-cost';
import type { KnownCharge } from '../x402-uncharged';
import { chatReasoningChoice } from './chat-reasoning';
import {
  CHAT_PHASE,
  CHAT_PREVIEW,
  CHAT_ROLE,
  MESSAGE_STATE,
} from './constants';
import type { DemoAuthorizationStatus } from './demo-account';
import type { ChatModel } from './model-types';
import type { ToolId } from './tools';

export type { ChatModel } from './model-types';

export { CHAT_PHASE, MESSAGE_STATE } from './constants';

export type ChatPhase = (typeof CHAT_PHASE)[keyof typeof CHAT_PHASE];
export type MessageState = (typeof MESSAGE_STATE)[keyof typeof MESSAGE_STATE];
export type TurnTiming = {
  started: number;
  first?: number;
  ended?: number;
  sellerBusy?: boolean;
};
export type ChatMessage = {
  activity?: TurnTiming;
  failureReason?: ChatFailureReason;
  id: string;
  role: (typeof CHAT_ROLE)[keyof typeof CHAT_ROLE];
  text: string;
  model: ChatModel;
  state: MessageState;
  tools: ToolId[];
  paymentMethod: PaymentMethod;
  sentAt: number | null;
  paymentSessionId?: string;
  reasoning?: ReasoningLevel;
  metrics?: ResponseMetrics;
  seller?: string;
  continuedDepositAtomic?: string;
};
export type PaymentChatRun = {
  id: string;
  prompt: string;
  draftRevision: number;
};
export type ChatRun = {
  id: string;
  phase: ChatPhase;
  model: ChatModel;
  tools: ToolId[];
  reply: string;
  offset: number;
};
export type ChatSession = {
  pinned?: true;
  id: string;
  title: string;
  draft: string;
  draftRevision: number;
  notice: string;
  noticeIsTurnFailure?: boolean;
  blocked: DemoAuthorizationStatus | null;
  messages: ChatMessage[];
  run: ChatRun | null;
  paymentRun: PaymentChatRun | null;
};
export type ChatSnapshot = { sessions: ChatSession[]; activeId: string };
export function createSession(id: string): ChatSession {
  return {
    id,
    title: 'New conversation',
    draft: '',
    draftRevision: 0,
    notice: '',
    blocked: null,
    messages: [],
    run: null,
    paymentRun: null,
  };
}
export function sampleReply(prompt: string, tools: readonly ToolId[]) {
  if (tools.length)
    return '## A clear path forward\n\nStart with the question, gather the relevant context, then turn it into a useful answer.\n\n- Use the enabled tools to gather context.\n- Keep track of the sources used.\n- Ask before expanding the task.\n\nWe can work through the task step by step and review the result together.';
  if (/code|build|program|project|codigo|código/i.test(prompt))
    return '## Start with something small\n\nGive the first version one clear responsibility. Keep the input and output explicit, then add complexity when it earns its place.\n\n```typescript\nfunction greeting(name: string): string {\n  return `Hello, ${name}.`;\n}\n```\n\n- Define what success looks like.\n- Build the smallest useful step.\n- Check the result before expanding.\n\nWhat would you like that first version to do?';
  return '## Let’s make it concrete\n\nA useful answer starts with the question behind the question. We can work through it one piece at a time.\n\n- **What do you know?** Start with one concrete example.\n- **What is uncertain?** Separate evidence from assumptions.\n- **What can you try?** Choose one small, reversible next step.\n\nChange a single assumption and look at what happens. That often reveals more than trying to solve the whole problem at once.\n\nWhich part would you like to explore first?';
}
export function startRun(
  session: ChatSession,
  prompt: string,
  model: ChatModel,
  tools: ToolId[],
  id: string,
  sentAt: number | null = null,
  reasoning?: ReasoningLevel,
): ChatSession {
  if (session.run || session.paymentRun || !prompt.trim()) return session;
  const text = prompt.trim();
  const choice = chatReasoningChoice(
    model,
    reasoning ? { modelId: model.id, level: reasoning } : null,
  );
  const settings = choice ? { reasoning: choice.value } : {};
  return {
    ...session,
    draft: '',
    title: session.messages.length
      ? session.title
      : text.slice(0, CHAT_PREVIEW.TITLE_LENGTH),
    messages: [
      ...session.messages,
      {
        id: `${id}-user`,
        role: CHAT_ROLE.USER,
        text,
        model: { ...model },
        state: MESSAGE_STATE.COMPLETE,
        tools: [],
        paymentMethod: PAYMENT_METHOD.USDC,
        sentAt,
        ...settings,
      },
      {
        id: `${id}-assistant`,
        role: CHAT_ROLE.ASSISTANT,
        text: '',
        model: { ...model },
        state: MESSAGE_STATE.PENDING,
        tools: [...tools],
        paymentMethod: PAYMENT_METHOD.USDC,
        sentAt: null,
        ...settings,
      },
    ],
    run: {
      id,
      phase: CHAT_PHASE.CONNECTING,
      model: { ...model },
      tools: [...tools],
      reply: sampleReply(text, tools),
      offset: 0,
    },
  };
}
export function advanceRun(session: ChatSession, id: string): ChatSession {
  const run = session.run;
  if (!run || run.id !== id) return session;
  if (run.phase === CHAT_PHASE.CONNECTING)
    return {
      ...session,
      run: {
        ...run,
        phase: run.tools.length ? CHAT_PHASE.TOOLS : CHAT_PHASE.RESPONDING,
      },
    };
  if (run.phase === CHAT_PHASE.TOOLS)
    return { ...session, run: { ...run, phase: CHAT_PHASE.RESPONDING } };
  const offset = Math.min(
    run.reply.length,
    run.offset + CHAT_PREVIEW.STREAM_CHUNK,
  );
  const complete = offset === run.reply.length;
  return {
    ...session,
    messages: session.messages.map((message) =>
      message.id === `${id}-assistant`
        ? {
            ...message,
            text: run.reply.slice(0, offset),
            state: complete ? MESSAGE_STATE.COMPLETE : MESSAGE_STATE.PENDING,
          }
        : message,
    ),
    run: complete ? null : { ...run, offset },
  };
}
export function stopRun(session: ChatSession): ChatSession {
  if (!session.run) return session;
  const id = `${session.run.id}-assistant`;
  return {
    ...session,
    run: null,
    messages: session.messages.map((message) =>
      message.id === id
        ? { ...message, state: MESSAGE_STATE.STOPPED }
        : message,
    ),
  };
}

export function toggleToolSelection(
  selected: readonly ToolId[],
  connected: readonly ToolId[],
  id: ToolId,
): ToolId[] {
  const enabled = selected.filter((item) => connected.includes(item));
  return enabled.includes(id)
    ? enabled.filter((item) => item !== id)
    : [...enabled, id];
}

export function sellerReviewBlocker(reason: ChatFailureReason | undefined) {
  return (
    reason === SESSION_CODES.BINDING ||
    reason === SESSION_CODES.PRICE_CHANGED ||
    reason === SESSION_CODES.REPLACEMENT_REQUIRED
  );
}

export function responseDetailsAvailable({
  failureReason,
}: Pick<ChatMessage, 'failureReason'>) {
  return (
    failureReason !== CHAT_FAILURE.WALLET_SHORT &&
    failureReason !== CHAT_FAILURE.CHANNEL_ASK &&
    failureReason !== CHAT_FAILURE.CHANNEL_STOP &&
    failureReason !== CHAT_FAILURE.CONTINUE_LIMIT
  );
}

export function restoredPaidDraft(session: ChatSession) {
  const run = session.paymentRun;
  return run && session.draftRevision === run.draftRevision
    ? run.prompt
    : session.draft;
}

export function messageStreaming({
  text,
  state,
}: Pick<ChatMessage, 'text' | 'state'>) {
  return state === MESSAGE_STATE.PENDING && !!text;
}

export function endActivity({ activity }: ChatMessage, now: () => number) {
  return activity ? { activity: { ...activity, ended: now() } } : {};
}

export function continuedFields(continued: ChannelContinued | undefined) {
  return continued
    ? {
        seller: continued.seller,
        continuedDepositAtomic: continued.depositAtomic,
      }
    : {};
}
export function completePaidRun(
  session: ChatSession,
  id: string,
  done: Pick<
    ChatMessage,
    'text' | 'model' | 'seller' | 'continuedDepositAtomic'
  >,
  metrics: ResponseMetrics | null | undefined,
  now: () => number,
): ChatSession {
  return {
    ...session,
    paymentRun: null,
    messages: session.messages.map((message) =>
      message.id === `${id}-assistant`
        ? {
            ...message,
            ...done,
            state: MESSAGE_STATE.COMPLETE,
            ...endActivity(message, now),
            ...(metrics ? { metrics } : {}),
          }
        : message,
    ),
  };
}
function awaitsRecordedCharge(message: ChatMessage) {
  return (
    !message.metrics &&
    (message.state === MESSAGE_STATE.STOPPED ||
      message.state === MESSAGE_STATE.FAILED)
  );
}
function withRecordedCharge(
  message: ChatMessage,
  record: KnownCharge | undefined,
): ChatMessage {
  return record && !record.free
    ? {
        ...message,
        metrics: observedResponse(null, chargeCost(record, record.policy)),
      }
    : message;
}
export function recordCharge(
  message: ChatMessage,
  records: readonly KnownCharge[],
): ChatMessage {
  if (!awaitsRecordedCharge(message)) return message;
  const record = records.find(({ id }) => `${id}-assistant` === message.id);
  return withRecordedCharge(message, record);
}
export function recordCharges(
  snapshot: ChatSnapshot,
  records: readonly KnownCharge[],
): ChatSnapshot {
  const firstByMessage = new Map<string, KnownCharge>();
  for (const record of records) {
    const key = `${record.id}-assistant`;
    if (!firstByMessage.has(key)) firstByMessage.set(key, record);
  }
  const sessions = snapshot.sessions.map((session) => {
    const messages = session.messages.map((item) =>
      awaitsRecordedCharge(item)
        ? withRecordedCharge(item, firstByMessage.get(item.id))
        : item,
    );
    return messages.some((item, index) => item !== session.messages[index])
      ? { ...session, messages }
      : session;
  });
  return sessions.some((item, index) => item !== snapshot.sessions[index])
    ? { ...snapshot, sessions }
    : snapshot;
}
export function failPaidRun(
  session: ChatSession,
  id: string,
  notice: string,
  failureReason: ChatFailureReason | undefined,
  now: () => number,
  seller?: string,
): ChatSession {
  if (session.paymentRun?.id !== id) {
    const credit = failureReason === CHAT_FAILURE.WELCOME_CREDIT;
    if (
      !credit &&
      !isNotSentReason(failureReason) &&
      !isUnchargedFailure(failureReason)
    )
      return session;
    const stopped = session.messages.find(
      (message) =>
        message.id === id + '-assistant' &&
        message.paymentMethod === PAYMENT_METHOD.USDC &&
        message.state === MESSAGE_STATE.STOPPED &&
        (credit || !message.text),
    );
    if (!stopped) return session;
    return {
      ...session,
      messages: session.messages.map((message) =>
        message === stopped ? { ...message, failureReason } : message,
      ),
    };
  }
  return {
    ...session,
    draft: restoredPaidDraft(session),
    paymentRun: null,
    notice,
    noticeIsTurnFailure: true,
    messages: session.messages.map((message) =>
      message.id === `${id}-assistant`
        ? {
            ...message,
            state: MESSAGE_STATE.FAILED,
            failureReason: failureReason ?? CHAT_FAILURE.INTERRUPTED,
            ...(seller && { seller }),
            ...endActivity(message, now),
          }
        : message,
    ),
  };
}
