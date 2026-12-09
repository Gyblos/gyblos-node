// One buyer conversation surface with a shared draft, history and payment provenance.
import {
  useImperativeHandle,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type Ref,
} from 'react';

import { CHAT_STORAGE_STATE } from '../constants';
import type { ReplacementTerms } from '../funding/model';
import { buyerBalanceStatus } from '../x402-model';
import type { ChatController } from './chat-controller';
import type { ReasoningSelection } from './chat-reasoning';
import { chatSendState } from './chat-send-state';
import { MESSAGE_STATE, type ChatMessage } from './chat-state';
import { ChatComposer } from './ChatComposer';
import {
  ChatHistoryDialog,
  ChatMetricsDialog,
  ChatToolsDialog,
} from './ChatDialogs';
import { ChatEmptyState, ChatQuickPrompts } from './ChatEmptyState';
import { ChatComposerActions, ChatModelControls } from './ChatModelControls';
import { ChatToolbar } from './ChatToolbar';
import { ChatLatestButton, ChatTranscript, groupTurns } from './ChatTranscript';
import { ComposerFunding } from './ComposerFunding';
import type { DemoAuthorizationStatus } from './demo-account';
import { FailedTurn } from './FailedTurn';
import type { ModelOption } from './ModelDropdown';
import type { ToolId } from './tools';
import { Note } from './UI';
import { useBuyerFunding } from './useBuyerFunding';
import { chatArchiveLabel } from './useChatArchive';
import { useChatBridge } from './useChatBridge';
import { useChatComposer } from './useChatComposer';
import { useChatNavigation } from './useChatNavigation';
import { useChatScroller } from './useChatScroller';

export type ChatHandle = {
  newChat: () => void;
  prefill: (text: string) => void;
  openChat: (id: string) => void;
};
type Props = {
  x402?: import('./useX402').X402View;
  onReviewX402?(): void;
  ref?: Ref<ChatHandle>;
  chat: ChatController;
  storageState: (typeof CHAT_STORAGE_STATE)[keyof typeof CHAT_STORAGE_STATE];
  model: ModelOption;
  online: boolean;
  active?: boolean;
  showToolbar?: boolean;
  connectedTools: ToolId[];
  onConnections(): void;
  onSettings(): void;
  onBrowseApplications: () => void;
  models: readonly ModelOption[];
  onSelectModel: (id: string) => void;
  confirmedPolicy?: string;
  replacement?: ReplacementTerms;
  onDefaultModel?: () => void;
  autoModels?: readonly string[];
  onAutoModel?: (name: string) => void;
  onBrowseModels: () => void;
  onAuthorize: () => DemoAuthorizationStatus;
  paymentControl: ReactNode;
  onBusyChange: (busy: boolean) => void;
};
export function Chat({
  x402,
  onReviewX402,
  ref,
  chat,
  storageState,
  model,
  online,
  active = true,
  connectedTools,
  onConnections,
  onSettings,
  onBrowseApplications,
  models,
  onSelectModel,
  confirmedPolicy,
  replacement,
  onDefaultModel,
  autoModels,
  onAutoModel,
  onBrowseModels,
  onAuthorize,
  paymentControl,
  onBusyChange,
  showToolbar = true,
}: Props) {
  const { sessions, activeId } = useSyncExternalStore(
    chat.subscribe,
    chat.getSnapshot,
  );
  const session = sessions.find((item) => item.id === activeId)!;
  const [details, setDetails] = useState<string | null>(null);
  const clear = () => setDetails(null);
  const [reasoning, setReasoning] = useState<ReasoningSelection | null>(null);
  const usingX402 = !!x402;
  const policy = x402?.state.policy;
  const payer = policy?.payer;
  const { funding, loading, refresh, verify } = useBuyerFunding(
    payer,
    model.offerId,
    active && usingX402 && !!payer,
    { followRefresh: true },
  );
  const balanceStatus = buyerBalanceStatus(
    payer ? loading : !!x402?.busy,
    x402?.state,
    !!payer,
  );
  const notice = session.noticeIsTurnFailure ? '' : session.notice;
  const run = session.run;
  const loadingHistory = storageState === CHAT_STORAGE_STATE.LOADING;
  const busy = Boolean(run || session.paymentRun);
  const send = chatSendState({
    x402,
    model,
    models,
    confirmedPolicy,
    replacement,
    funding,
    loading,
    reasoning,
  });
  const { limitNotice, channelNotice, buyerModel, composerModel, thinking } =
    send;
  const canSend =
    !limitNotice &&
    !channelNotice &&
    !loadingHistory &&
    online &&
    !busy &&
    (!usingX402 || !x402?.busy);
  const turns = groupTurns(session.messages);
  const scroll = useChatScroller({
    active,
    activeId,
    draft: session.draft,
    messages: session.messages,
  });
  const composerState = useChatComposer({
    chat,
    session,
    x402,
    onReviewX402,
    model,
    send,
    canSend,
    loadingHistory,
    online,
    busy,
    active,
    activeId,
    connectedTools,
    confirmedPolicy,
    replacement,
    verify,
    onAuthorize,
    scroll,
  });
  const {
    selectedTools,
    setSelectedTools,
    setAllowedTools,
    pendingSend,
    setPendingSend,
    setDraft,
    toggleTool,
    stop,
    start,
    submit,
    resend,
  } = composerState;
  const modelPulse = useChatBridge({
    chat,
    online,
    free: model.free,
    modelId: model.id,
    sessions,
    loadingHistory,
    onBusyChange,
  });
  const navigation = useChatNavigation({
    chat,
    activeId,
    loadingHistory,
    draft: session.draft,
    setDraft,
    setSelectedTools,
    setAllowedTools,
    setPendingSend,
    clearDetails: clear,
    scroll,
  });
  const {
    historyOpen,
    setHistoryOpen,
    copied,
    reset,
    editFailedQuestion,
    openSession,
    copy,
  } = navigation;
  function write(text: string) {
    setDraft(text);
    scroll.focusComposer();
  }

  useImperativeHandle(ref, () => ({
    newChat: () => reset(),
    prefill: (text) => reset(text),
    openChat: (id) => {
      if (!loadingHistory) openSession(id);
    },
  }));

  function recovery(answer: ChatMessage, user?: ChatMessage) {
    return (
      (answer.failureReason || answer.state === MESSAGE_STATE.FAILED) && (
        <FailedTurn
          message={answer}
          onConnections={onConnections}
          onSellers={onBrowseModels}
          buyer={x402}
          separateDraft={
            !!user && !!session.draft && session.draft !== user.text
          }
          onReview={onReviewX402}
          onSettings={onSettings}
          onConfirmedReplacement={resend(answer, user)}
          onEdit={() => user && editFailedQuestion(user.text)}
          onSendAgain={() => void submit()}
        />
      )
    );
  }
  return (
    <main className="chat-page enhanced-chat">
      {(storageState === CHAT_STORAGE_STATE.UNAVAILABLE ||
        storageState === CHAT_STORAGE_STATE.PINS_UNAVAILABLE) && (
        <Note>{chatArchiveLabel(storageState)}</Note>
      )}
      <ChatToolbar
        visible={showToolbar}
        disabled={loadingHistory}
        history={() => setHistoryOpen(true)}
        fresh={() => reset()}
      />
      <div
        className={`chat-stage${!session.messages.length ? ' is-empty' : ''}`}
      >
        <div
          ref={scroll.scroller}
          className={`conversation${!session.messages.length ? ' empty' : ''}`}
          onScroll={scroll.onScroll}
        >
          {!session.messages.length ? (
            <ChatEmptyState
              online={online}
              pulse={modelPulse}
              open={onConnections}
            />
          ) : (
            <ChatTranscript
              turns={turns}
              session={session}
              copied={copied}
              online={online}
              busy={busy}
              recovery={recovery}
              onCopy={(text, id) => void copy(text, id)}
              onDraft={write}
              onDetails={setDetails}
            />
          )}
        </div>
        <ChatLatestButton
          visible={!scroll.nearBottom && session.messages.length > 0}
          onJump={scroll.jumpToLatest}
        />
        <div className="composer-wrap">
          {!online && (
            <p className="chat-notice" role="status">
              Connection paused. Your conversation and draft are kept.
            </p>
          )}
          {active && usingX402 && x402 && (
            <ComposerFunding
              buyer={x402}
              funding={funding}
              balanceStatus={balanceStatus}
              checking={active && usingX402 && !!payer && loading}
            />
          )}
          <ChatComposer
            disabled={loadingHistory}
            ref={scroll.composer}
            inputRef={scroll.input}
            placeholder={
              !online
                ? 'Your draft stays here while paused.'
                : busy
                  ? 'Write a follow-up…'
                  : 'Message'
            }
            value={session.draft}
            onChange={setDraft}
            onSubmit={() => void submit()}
          >
            <ChatModelControls
              model={composerModel}
              models={models}
              networkOnly={usingX402}
              buyerId={buyerModel.id}
              onSelectModel={onSelectModel}
              onDefaultModel={onDefaultModel}
              onBrowse={onBrowseModels}
              autoModels={autoModels}
              onAutoModel={onAutoModel}
              paidAuto={policy ? !!policy.paidAuto : undefined}
              funding={funding}
              refreshFunding={usingX402 && payer ? refresh : undefined}
              reasoning={thinking}
              onReasoning={(level) =>
                setReasoning({ modelId: composerModel.id, level })
              }
              tools={{
                selected: selectedTools,
                connected: connectedTools,
                unavailable: usingX402,
                onToggle: toggleTool,
                onBrowse: onBrowseApplications,
              }}
              paymentControl={paymentControl}
            />
            <ChatComposerActions
              session={session}
              usingX402={usingX402}
              x402Ready={send.x402Ready}
              policy={policy}
              busy={busy}
              free={model.free}
              canSend={canSend}
              onStop={stop}
            />
          </ChatComposer>
          {!session.messages.length && (
            <ChatQuickPrompts disabled={loadingHistory} pick={write} />
          )}
          <p className="composer-note" role="status">
            {limitNotice ||
              channelNotice ||
              notice ||
              (busy && session.draft.trim()
                ? run
                  ? 'Draft kept · stop or wait to send'
                  : 'Draft kept · wait for the response'
                : 'Enter to send · Shift+Enter for a new line')}
          </p>
        </div>
      </div>
      <ChatHistoryDialog
        open={historyOpen}
        close={() => setHistoryOpen(false)}
        storageState={storageState}
        sessions={sessions}
        activeId={activeId}
        onOpenSession={openSession}
        onNewConversation={() => reset()}
        onReviewX402={onReviewX402}
      />
      <ChatMetricsDialog details={details} session={session} close={clear} />
      <ChatToolsDialog
        pendingSend={pendingSend}
        close={() => setPendingSend(null)}
        onContinue={(text, tools) => {
          setAllowedTools((previous) => [...new Set([...previous, ...tools])]);
          setPendingSend(null);
          start(text, tools);
        }}
        onWithoutTools={(text) => {
          setPendingSend(null);
          start(text, []);
        }}
      />
    </main>
  );
}
