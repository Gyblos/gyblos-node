import { useLayoutEffect, useRef } from 'react';

import type { BuyerFunding, ReplacementTerms } from '../funding/model';
import type { ChatController } from './chat-controller';
import {
  resendTarget,
  startTurn,
  submitTurn,
  type SendContext,
} from './chat-send';
import type { chatSendState } from './chat-send-state';
import type { ChatMessage, ChatSession } from './chat-state';
import type { DemoAuthorizationStatus } from './demo-account';
import type { ModelOption } from './model-types';
import type { ToolId } from './tools';
import { useChatStop } from './useChatStop';
import { useChatTools } from './useChatTools';
import type { X402View } from './useX402';

type Props = {
  chat: ChatController;
  session: ChatSession;
  x402?: X402View;
  onReviewX402?(): void;
  model: ModelOption;
  send: ReturnType<typeof chatSendState>;
  canSend: boolean;
  loadingHistory: boolean;
  online: boolean;
  busy: boolean;
  active: boolean;
  activeId: string;
  connectedTools: ToolId[];
  confirmedPolicy?: string;
  replacement?: ReplacementTerms;
  verify: () => Promise<BuyerFunding | null>;
  onAuthorize: () => DemoAuthorizationStatus;
  scroll: {
    captureComposer(): void;
    discardTransition(): void;
    followLatest(): void;
    focusComposer(): void;
  };
};

export function useChatComposer(props: Props) {
  const { chat, session, x402, model, send, canSend, loadingHistory } = props;
  const { connectedTools, confirmedPolicy, replacement, verify } = props;
  const { online, busy, active, activeId, scroll } = props;
  const { composerModel, thinking, freeOnly, x402Ready, pinnedPaid } = send;
  const tools = useChatTools(connectedTools);
  const verification = useRef<symbol | null>(null);

  useLayoutEffect(
    () => () => {
      verification.current = null;
    },
    [
      active,
      activeId,
      model,
      confirmedPolicy,
      replacement,
      session.draftRevision,
      loadingHistory,
      online,
      busy,
      x402Ready,
      send.limitNotice,
      x402?.state.policy?.payer,
      x402?.state.policy?.policyId,
    ],
  );

  const context: SendContext = {
    ...tools,
    chat,
    session,
    x402,
    onReviewX402: props.onReviewX402,
    model,
    composerModel,
    reasoning: thinking?.value,
    freeOnly,
    x402Ready,
    pinnedPaid,
    canSend,
    busy,
    confirmedPolicy,
    replacement,
    verify,
    verification,
    onAuthorize: props.onAuthorize,
    ...scroll,
  };

  function setDraft(text: string) {
    if (loadingHistory) return;
    chat.setDraft(text);
  }
  function start(text: string, tools: ToolId[]) {
    startTurn(context, text, tools);
  }
  function resend(answer: ChatMessage, user: ChatMessage | undefined) {
    return resendTarget(context, answer, user);
  }
  async function submit(replacementConfirmed = false) {
    await submitTurn(context, replacementConfirmed);
  }
  const stop = useChatStop({ chat, x402, active, activeId });

  return { ...tools, setDraft, stop, start, submit, resend };
}
