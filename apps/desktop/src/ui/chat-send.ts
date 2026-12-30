import { catalogRouteName } from '@gyblos/node/catalog-model';
import type { ReasoningLevel } from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';

import { CHAT_FAILURE } from '../constants';
import type { BuyerFunding } from '../funding/model';
import { NOT_SENT_TEXT } from '../never-sent';
import { X402_ACTION } from '../x402-model';
import { channelRefusal, type ChannelRefusal } from './channel-check';
import type { ChatController } from './chat-controller';
import type { ChatMessage, ChatSession } from './chat-state';
import { MODEL_SOURCE } from './constants';
import type { DemoAuthorizationStatus } from './demo-account';
import type { ChatModel, ModelOption } from './model-types';
import { pendingPayment } from './pending-payment';
import type { ToolId } from './tools';
import type { X402View } from './useX402';
import { replacementRequest, replacementResendable } from './when-exhausted';

export type PendingSend = { text: string; tools: ToolId[] };

export type SendContext = {
  chat: ChatController;
  session: ChatSession;
  x402?: X402View;
  onReviewX402?(): void;
  model: ModelOption;
  composerModel: ModelOption;
  reasoning?: ReasoningLevel;
  freeOnly: boolean;
  x402Ready: boolean | undefined;
  pinnedPaid: boolean;
  canSend: boolean;
  busy: boolean;
  confirmedPolicy?: string;
  refreshFunding(): void;
  observe: () => Promise<BuyerFunding | null>;
  chosenTools: readonly ToolId[];
  allowedTools: readonly ToolId[];
  onAuthorize: () => DemoAuthorizationStatus;
  setPendingSend(pending: PendingSend): void;
  captureComposer(): void;
  discardTransition(): void;
  followLatest(): void;
  focusComposer(): void;
};

export function resendTarget(
  context: SendContext,
  answer: ChatMessage,
  user: ChatMessage | undefined,
) {
  return replacementResendable({
    latest: answer === context.session.messages.at(-1),
    question: user?.text,
    draft: context.session.draft,
    turnModel: answer.model,
    composerModel: context.composerModel,
  })
    ? () => void submitTurn(context, true)
    : undefined;
}

export function startTurn(context: SendContext, text: string, tools: ToolId[]) {
  const { chat, session, model, onAuthorize } = context;
  if (!text.trim() || context.busy) return;
  if (!session.messages.length) context.captureComposer();
  const runId = crypto.randomUUID();
  if (!chat.start(text, model, tools, runId, onAuthorize, context.reasoning)) {
    context.discardTransition();
    return;
  }
  context.followLatest();
  context.focusComposer();
}

function prepareSend(context: SendContext) {
  if (!context.session.messages.length) context.captureComposer();
  context.followLatest();
}

export async function submitTurn(
  context: SendContext,
  replacementConfirmed: boolean,
) {
  if (!context.canSend || !context.session.draft.trim()) return;
  const { chat, session, x402, composerModel, x402Ready } = context;
  if (!x402) return sendUnpaidTurn(context);
  if (!x402Ready) {
    context.onReviewX402?.();
    return;
  }
  prepareSend(context);
  const id = crypto.randomUUID();
  const conversation = chat.startPayment(
    session.draft,
    composerModel,
    id,
    x402.state.summary.sessionId ?? undefined,
  );
  if (!conversation) return;
  const request = paymentRequest(context, x402, id, replacementConfirmed);
  const pending = pendingPayment(chat, conversation, id);
  const refusals: ChannelRefusal[] = [];
  if (context.pinnedPaid)
    pending.check = async () => {
      const refused = await channelRefusal(
        context.observe,
        x402.state,
        pending,
      );
      if (refused) refusals.push(refused);
      return !refused;
    };
  const result = await x402.run(
    request,
    (text, arrivedAt) => chat.appendBuyer(conversation, id, text, arrivedAt),
    pending,
  );
  const [refused] = refusals;
  if (refused) context.refreshFunding();
  if (result === undefined)
    chat.failPayment(
      conversation,
      id,
      refused?.notice ?? NOT_SENT_TEXT,
      refused?.reason ?? CHAT_FAILURE.NOT_SENT,
    );
  else if (result?.reply)
    chat.completePayment(
      conversation,
      id,
      result.reply.text,
      composerModel,
      result.reply.metrics,
      result.reply.continued,
    );
  else
    chat.failPayment(
      conversation,
      id,
      result?.error ??
        'Response unavailable. Review the chat budget in Billing before trying again.',
      result?.failureReason,
      result?.seller,
    );
}

function paymentRequest(
  context: SendContext,
  x402: X402View,
  id: string,
  replacementConfirmed: boolean,
) {
  const { model, freeOnly } = context;
  return {
    action: X402_ACTION.SEND,
    id,
    prompt: context.session.draft,
    ...(freeOnly && {
      freeOnly: true,
      policyId: x402.state.policy?.policyId,
    }),
    ...pickedFreeModel(model, x402.state.policy),
    ...(model.automatic && {
      auto: true,
      model: model.name,
      policyId: context.confirmedPolicy,
    }),
    ...offerRequest(model, context.confirmedPolicy),
    ...replacementRequest(replacementConfirmed, model),
  };
}

function pickedFreeModel(
  model: ModelOption,
  policy: X402View['state']['policy'],
) {
  if (
    model.source !== MODEL_SOURCE.ANNOUNCED ||
    !model.free ||
    !policy?.autoRoutes
  )
    return {};
  const { name: modelId, variant = null, quantization = null } = model;
  const name = catalogRouteName({ modelId, variant, quantization });
  return name === policy.model ? {} : { model: name };
}

export type OfferRequest = {
  offerId?: string;
  policyId?: string;
  shownPrices?: TokenPricesV2;
};

export function offerRequest(
  model: Pick<ChatModel, 'offerId' | 'prices'>,
  confirmedPolicy: string | undefined,
): OfferRequest {
  return model.offerId
    ? {
        offerId: model.offerId,
        policyId: confirmedPolicy,
        shownPrices: model.prices,
      }
    : {};
}

function sendUnpaidTurn(context: SendContext) {
  const { session, chosenTools, allowedTools } = context;
  if (chosenTools.some((id) => !allowedTools.includes(id)))
    context.setPendingSend({ text: session.draft, tools: [...chosenTools] });
  else startTurn(context, session.draft, [...chosenTools]);
}
