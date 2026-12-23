// Coordinates in-memory chat sessions and synthetic response timers for the renderer.
// Never writes files or calls providers, wallets, tools or payment services.
import type { ReasoningLevel } from '@gyblos/protocol/constants';

import type { ChannelContinued } from '../channel-settings';
import { restoreChatArchive, type ChatArchive } from '../chat-archive-model';
import {
  CHAT_FAILURE,
  CHAT_STORAGE,
  PAYMENT_METHOD,
  type ChatFailureReason,
} from '../constants';
import { parseResponseMetrics } from '../response-metrics';
import {
  advanceRun,
  completePaidRun,
  continuedFields,
  createSession,
  endActivity,
  failPaidRun,
  recordCharges,
  restoredPaidDraft,
  startRun,
  stopRun,
  type ChatSession,
  type ChatSnapshot,
} from './chat-state';
import {
  CHAT_PHASE,
  CHAT_PREVIEW,
  CHAT_ROLE,
  DEMO_AUTH,
  MESSAGE_STATE,
} from './constants';
import {
  chatAuthorizationNotice,
  type DemoAuthorizationStatus,
} from './demo-account';
import type { ChatModel } from './model-types';
import type { ToolId } from './tools';

export type ChatScheduler = {
  schedule: (callback: () => void, delay: number) => () => void;
};
type ScheduledRun = { run: NonNullable<ChatSession['run']>; cancel(): void };

export class ChatController {
  private snapshot: ChatSnapshot;
  private online = true;
  private restoring = false;
  private scheduler: ChatScheduler | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly timers = new Map<string, ScheduledRun>();

  constructor(
    firstId: string,
    private readonly now: () => number = Date.now,
    private readonly activityClock: () => number = () => performance.now(),
  ) {
    this.snapshot = { sessions: [createSession(firstId)], activeId: firstId };
  }
  getSnapshot = () => this.snapshot;
  setRestoring(value: boolean) {
    this.restoring = value;
  }
  restoreArchive(archive: ChatArchive) {
    this.publish(restoreChatArchive(archive));
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  attachScheduler(scheduler: ChatScheduler) {
    this.scheduler = scheduler;
    this.syncTimers();
    return () => {
      if (this.scheduler !== scheduler) return;
      for (const timer of this.timers.values()) timer.cancel();
      this.timers.clear();
      this.scheduler = null;
    };
  }
  setOnline(online: boolean) {
    if (this.online === online) return;
    this.online = online;
    this.publish({
      ...this.snapshot,
      sessions: online
        ? this.snapshot.sessions
        : this.snapshot.sessions.map(stopRun),
    });
  }
  newChat(id: string, draft = '') {
    if (this.restoring) return;
    this.publish({
      activeId: id,
      sessions: [...this.snapshot.sessions, { ...createSession(id), draft }],
    });
  }
  renameChat(id: string, title: string) {
    const name = title.trim();
    if (
      !this.restoring &&
      this.hasSession(id) &&
      name &&
      name.length <= CHAT_STORAGE.MAX_TITLE_CHARACTERS
    )
      this.updateSession(id, (session) => ({ ...session, title: name }));
  }
  pinChat(id: string, pinned: boolean) {
    if (this.restoring || !this.hasSession(id)) return;
    this.updateSession(id, (session) => {
      const next = { ...session };
      if (pinned) next.pinned = true;
      else delete next.pinned;
      return next;
    });
  }
  deleteChat(id: string, replacement: string) {
    const current = this.snapshot.sessions.find((session) => session.id === id);
    if (this.restoring || !current || current.run || current.paymentRun) return;
    const sessions = this.snapshot.sessions.filter(
      (session) => session.id !== id,
    );
    if (!sessions.length) sessions.push(createSession(replacement));
    this.publish({
      sessions,
      activeId:
        this.snapshot.activeId === id
          ? sessions[sessions.length - 1]!.id
          : this.snapshot.activeId,
    });
  }
  openChat(id: string) {
    if (this.restoring) return;
    if (
      id === this.snapshot.activeId ||
      !this.snapshot.sessions.some((item) => item.id === id)
    )
      return;
    this.publish({ activeId: id, sessions: this.snapshot.sessions });
  }
  setDraft(draft: string) {
    if (this.restoring) return;
    this.updateActive((session) => ({
      ...session,
      draft,
      draftRevision: session.draftRevision + 1,
    }));
  }
  setNotice(notice: string, sessionId = this.snapshot.activeId) {
    this.publish({
      ...this.snapshot,
      sessions: this.snapshot.sessions.map((session) =>
        session.id === sessionId
          ? { ...session, notice, noticeIsTurnFailure: false, blocked: null }
          : session,
      ),
    });
  }
  modelChanged(free: boolean) {
    if (!free) return;
    const sessions = this.snapshot.sessions.map((session) =>
      session.blocked === DEMO_AUTH.BALANCE ||
      session.blocked === DEMO_AUTH.LIMIT
        ? { ...session, notice: '', blocked: null }
        : session,
    );
    if (
      sessions.some(
        (session, index) => session !== this.snapshot.sessions[index],
      )
    )
      this.publish({ ...this.snapshot, sessions });
  }
  stop() {
    this.updateActive(stopRun);
  }
  start(
    text: string,
    model: ChatModel,
    tools: ToolId[],
    runId: string,
    authorize: () => DemoAuthorizationStatus,
    reasoning?: ReasoningLevel,
  ) {
    if (this.restoring) return false;
    const session = this.snapshot.sessions.find(
      (item) => item.id === this.snapshot.activeId,
    )!;
    if (session.run || session.paymentRun || !text.trim()) return false;
    const status = this.online ? authorize() : DEMO_AUTH.OFFLINE;
    if (status !== DEMO_AUTH.APPROVED) {
      this.updateActive((item) => ({
        ...item,
        notice: chatAuthorizationNotice(status),
        noticeIsTurnFailure: false,
        blocked: status,
      }));
      return false;
    }
    this.updateActive((item) => ({
      ...startRun(item, text, model, tools, runId, this.now(), reasoning),
      notice: '',
      blocked: null,
    }));
    return true;
  }
  startPayment(
    prompt: string,
    model: ChatModel,
    id: string,
    paymentSessionId?: string,
  ) {
    if (this.restoring) return null;
    const session = this.snapshot.sessions.find(
      (item) => item.id === this.snapshot.activeId,
    )!;
    if (session.run || session.paymentRun || !prompt.trim()) return null;
    this.updateActive((item) => ({
      ...item,
      title: item.messages.length
        ? item.title
        : prompt.trim().slice(0, CHAT_PREVIEW.TITLE_LENGTH),
      draft: '',
      notice: '',
      blocked: null,
      paymentRun: { id, prompt, draftRevision: item.draftRevision },
      messages: [
        ...item.messages,
        {
          id: `${id}-user`,
          role: CHAT_ROLE.USER,
          text: prompt,
          model: { ...model },
          state: MESSAGE_STATE.COMPLETE,
          tools: [],
          paymentMethod: PAYMENT_METHOD.USDC,
          ...(paymentSessionId ? { paymentSessionId } : {}),
          sentAt: this.now(),
        },
        {
          id: `${id}-assistant`,
          role: CHAT_ROLE.ASSISTANT,
          text: '',
          model: { ...model },
          state: MESSAGE_STATE.PENDING,
          tools: [],
          paymentMethod: PAYMENT_METHOD.USDC,
          ...(paymentSessionId ? { paymentSessionId } : {}),
          sentAt: null,
          activity: { started: this.activityClock() },
        },
      ],
    }));
    return session.id;
  }
  completePayment(
    sessionId: string,
    id: string,
    text: string,
    model: ChatModel,
    observations?: unknown,
    continued?: ChannelContinued,
  ) {
    const metrics = parseResponseMetrics(observations);
    const done = { text, model: { ...model }, ...continuedFields(continued) };
    this.updatePayment(sessionId, id, (session) =>
      completePaidRun(session, id, done, metrics, this.activityClock),
    );
  }
  recordCharges(records: Parameters<typeof recordCharges>[1]) {
    const next = recordCharges(this.snapshot, records);
    if (!this.restoring && next !== this.snapshot) this.publish(next);
  }
  appendBuyer(sessionId: string, id: string, text: string, arrivedAt?: number) {
    if (!text) return;
    this.updatePayment(sessionId, id, (session) => ({
      ...session,
      messages: session.messages.map((message) =>
        message.id === `${id}-assistant` &&
        message.paymentMethod === PAYMENT_METHOD.USDC
          ? {
              ...message,
              text: message.text + text,
              ...(message.activity &&
                message.activity.first === undefined && {
                  activity: {
                    ...message.activity,
                    first: arrivedAt ?? this.activityClock(),
                  },
                }),
            }
          : message,
      ),
    }));
  }
  stopBuyer(sessionId: string, id: string, flush?: () => void) {
    flush?.();
    this.updatePayment(sessionId, id, (session) =>
      session.messages.at(-1)?.paymentMethod !== PAYMENT_METHOD.USDC
        ? session
        : {
            ...session,
            draft: restoredPaidDraft(session),
            paymentRun: null,
            messages: session.messages.map((message) =>
              message.id === `${id}-assistant`
                ? {
                    ...message,
                    state: MESSAGE_STATE.STOPPED,
                    failureReason: CHAT_FAILURE.INTERRUPTED,
                    ...endActivity(message, this.activityClock),
                  }
                : message,
            ),
          },
    );
  }
  failPayment(
    sessionId: string,
    id: string,
    notice: string,
    reason?: ChatFailureReason,
    seller?: string,
  ) {
    this.updatePayment(
      sessionId,
      id,
      (run) => failPaidRun(run, id, notice, reason, this.activityClock, seller),
      true,
    );
  }
  private updatePayment(
    sessionId: string,
    id: string,
    update: (session: ChatSession) => ChatSession,
    includeStopped = false,
  ) {
    this.updateSession(sessionId, (item) =>
      includeStopped || item.paymentRun?.id === id ? update(item) : item,
    );
  }
  private updateActive(update: (session: ChatSession) => ChatSession) {
    this.updateSession(this.snapshot.activeId, update);
  }
  private updateSession(
    id: string,
    update: (session: ChatSession) => ChatSession,
  ) {
    this.publish({
      ...this.snapshot,
      sessions: this.snapshot.sessions.map((item) =>
        item.id === id ? update(item) : item,
      ),
    });
  }
  private hasSession(id: string) {
    return this.snapshot.sessions.some((item) => item.id === id);
  }
  private publish(snapshot: ChatSnapshot) {
    this.snapshot = snapshot;
    this.syncTimers();
    for (const listener of this.listeners) listener();
  }
  private syncTimers() {
    if (!this.scheduler) return;
    const sessions = this.snapshot.sessions;
    for (const [id, timer] of this.timers) {
      if (sessions.find((item) => item.id === id)?.run === timer.run) continue;
      timer.cancel();
      this.timers.delete(id);
    }
    for (const session of sessions) {
      const run = session.run;
      if (!run || this.timers.has(session.id)) continue;
      const delay =
        run.phase === CHAT_PHASE.RESPONDING
          ? CHAT_PREVIEW.STREAM_DELAY_MS
          : run.phase === CHAT_PHASE.TOOLS
            ? CHAT_PREVIEW.TOOL_DELAY_MS
            : CHAT_PREVIEW.CONNECT_DELAY_MS;
      const timer: ScheduledRun = { run, cancel: () => {} };
      timer.cancel = this.scheduler.schedule(() => {
        if (this.timers.get(session.id) !== timer) return;
        this.timers.delete(session.id);
        this.publish({
          ...this.snapshot,
          sessions: this.snapshot.sessions.map((item) =>
            item.id === session.id ? advanceRun(item, run.id) : item,
          ),
        });
      }, delay);
      this.timers.set(session.id, timer);
    }
  }
}
