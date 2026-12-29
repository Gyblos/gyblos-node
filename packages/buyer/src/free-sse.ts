// Serializes incremental free answers to the supported OpenAI-compatible SSE subset.
// Backpressure is awaited; disconnects/abort stop writes, and failures never emit a success terminal.
import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';

import { HTTP_STATUS, UNITS } from '@gyblos/config';
import type { BuyerRoutingCode } from '@gyblos/core/constants';
import type { BuyerApiKeyOperation } from '@gyblos/node/buyer-api-keys';
import type { SessionApproval } from '@gyblos/node/session-accounting';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import type { BuyerKeyCode } from '@gyblos/protocol/buyer-api-keys';
import {
  FREE_CHAT_ROLES,
  FREE_EXECUTION,
  REASONING_LEVELS,
  type FreeExecutionCode,
  type OfferPricingKind,
  type PaymentErrorCode,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';
import type {
  FreeExecutionBuildInput,
  FreeExecutionResult,
  FreeExecutionStop,
} from '@gyblos/protocol/free-execution';
import type { PaidExecutionCode } from '@gyblos/protocol/paid/constants';
import type { SessionCode } from '@gyblos/protocol/payment-session';

import { chatErrorReason } from './chat-error-reason';
import { openAiCallsOut } from './chat-tools';
import {
  BUYER_EXECUTION_FIELD,
  FREE_BUYER,
  FREE_BUYER_CODES,
  PAID_BUYER,
  type FreeBuyerCode,
  type PaidBuyerCode,
} from './constants';
import { FreeBuyerError } from './free-chat';
import type { RoutedModel } from './model-routes';
import type { SelectionDecision } from './selection';
import { slowSellerMessage } from './slow-seller';
import { waitingSignal } from './waiting-signal';

// What a paid request cost, as the buyer counted it and as the seller claimed; amounts are atomic
// units of the test token. A free request carries none.
export interface ChatPayment {
  session?: SessionApproval;
  verdict: string;
  maxAtomic: string;
  expectedAtomic: string;
  chargedAtomic: string | null;
  sellerAtomic: string | null;
  feeAtomic: string | null;
  refundedAtomic: string | null;
  // Whether the buyer kept a record for reconciliation; false for a settled request.
  recorded: boolean;
  transaction?: string;
}
export type ChatResult = FreeExecutionResult & {
  reasoningLevel?: ReasoningLevel | undefined;
  reasoning?: string | undefined;
  payment?: ChatPayment;
  execution?: OfferPricingKind;
  // The stop sequence the buyer ended the answer at (see chat-stop.ts), for formats that name it.
  stopSequence?: string;
};
export const executionFields = (result: ChatResult) => ({
  ...(result.execution && { [BUYER_EXECUTION_FIELD]: result.execution }),
  ...(result.reasoningLevel && {
    [BUYER_API.REASONING_LEVEL_FIELD]: result.reasoningLevel,
  }),
});
export const shownResult = (
  result: ChatResult,
  model: RoutedModel | undefined,
): ChatResult => ({
  ...result,
  ...(model?.excludeReasoning && { reasoning: undefined }),
  reasoningLevel:
    model?.reasoning && (result.reasoningLevel ?? REASONING_LEVELS.OFF),
});

export type ChatErrorCode =
  | BuyerRoutingCode
  | BuyerKeyCode
  | SessionCode
  | FreeBuyerCode
  | PaidBuyerCode
  | FreeExecutionCode
  | PaidExecutionCode
  | PaymentErrorCode
  | Exclude<SelectionDecision, { ok: true }>['code'];

export const paymentFields = (payment: ChatPayment | undefined) =>
  payment ? { [PAID_BUYER.paymentField]: payment } : {};

// `model`: the routed model a request named, when the endpoint serves several.
export type FreeChatStreamExecutor = (
  input: FreeExecutionBuildInput,
  signal: AbortSignal,
  onDelta: (
    text: string,
    requestDigest?: string,
    reasoning?: boolean,
  ) => Promise<void>,
  model?: RoutedModel,
  permission?: BuyerApiKeyOperation,
) => Promise<ChatResult>;
export type FreeChatExecutor = (
  input: FreeExecutionBuildInput,
  signal: AbortSignal,
  onDelta?: undefined,
  model?: RoutedModel,
  permission?: BuyerApiKeyOperation,
) => Promise<ChatResult>;
export type ChatDelta = Parameters<FreeChatStreamExecutor>[2];
export type ChatExecutors = {
  execute: FreeChatExecutor;
  stream?: FreeChatStreamExecutor;
};
function active(response: ServerResponse, signal: AbortSignal) {
  if (signal.aborted || response.destroyed || response.writableEnded)
    throw new FreeBuyerError(FREE_BUYER_CODES.UNAVAILABLE);
}
async function write(
  response: ServerResponse,
  data: string,
  signal: AbortSignal,
) {
  active(response, signal);
  if (response.write(data)) return;
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      response.removeListener('drain', drained);
      response.removeListener('close', aborted);
      signal.removeEventListener('abort', aborted);
    };
    const drained = () => {
      cleanup();
      resolve();
    };
    const aborted = () => {
      cleanup();
      reject(new FreeBuyerError(FREE_BUYER_CODES.UNAVAILABLE));
    };
    response.once('drain', drained);
    response.once('close', aborted);
    signal.addEventListener('abort', aborted, { once: true });
    if (signal.aborted || response.destroyed) aborted();
  });
  active(response, signal);
}
// How a stream is spelled on the wire: OpenAI chunks, or Anthropic's named events.
export interface ChatStreamFormat {
  waiting?(opened: boolean): string;
  // Written once, before the first text; may be empty.
  open(): string;
  delta(
    text: string,
    first: boolean,
    requestDigest?: string,
    reasoning?: boolean,
  ): string;
  // Everything after the last text, through the stream's terminal marker.
  close(result: ChatResult): string;
  error(
    code: ChatErrorCode,
    stop: FreeExecutionStop,
    payment?: ChatPayment,
  ): string;
}

export async function executeFreeSse(
  execute: FreeChatStreamExecutor,
  input: FreeExecutionBuildInput,
  signal: AbortSignal,
  response: ServerResponse,
  format: ChatStreamFormat,
  model?: RoutedModel,
) {
  let text = '';
  let reasoning = '';
  let textBytes = 0;
  let initial = true;
  let opened = false;
  const head = () => {
    if (response.headersSent) return;
    response.writeHead(HTTP_STATUS.ok, {
      'content-type': FREE_BUYER.streamContentType,
      'cache-control': 'no-cache',
      [FREE_BUYER.noRetryHeader]: 'false',
    });
  };
  const waiting = waitingSignal(
    response,
    signal,
    head,
    () => format.waiting?.(opened) ?? '',
  );
  const begin = async () => {
    active(response, signal);
    if (opened) return;
    opened = true;
    head();
    const opening = format.open();
    if (opening) await write(response, opening, signal);
  };
  const result = await execute(
    input,
    signal,
    async (fragment, requestDigest, thinking) => {
      active(response, signal);
      const previous = thinking ? reasoning : text;
      const lead = previous.charCodeAt(previous.length - 1);
      const trail = fragment.charCodeAt(0);
      const pair =
        lead >= 0xd800 && lead <= 0xdbff && trail >= 0xdc00 && trail <= 0xdfff;
      textBytes += Buffer.byteLength(fragment) - (pair ? 2 : 0);
      if (textBytes > FREE_EXECUTION.outputBytes)
        throw new FreeBuyerError(FREE_BUYER_CODES.TOO_LARGE);
      if (thinking) reasoning += fragment;
      else text += fragment;
      if (thinking && model?.excludeReasoning) return;
      await begin();
      await write(
        response,
        format.delta(fragment, initial, requestDigest, thinking),
        signal,
      );
      initial = false;
      waiting.rest();
    },
    model,
  ).finally(waiting.close);
  active(response, signal);
  if (text !== result.text || reasoning !== (result.reasoning ?? ''))
    throw new FreeBuyerError(FREE_BUYER_CODES.INTERNAL);
  await begin();
  await write(response, format.close(shownResult(result, model)), signal);
  active(response, signal);
  response.end();
}

const sse = (data: unknown, event?: string) =>
  `${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(data)}\n\n`;

export function cachedReads(usage: ChatResult['usage']) {
  const cached =
    'cachedInputTokens' in usage ? usage.cachedInputTokens : undefined;
  return typeof cached === 'number' &&
    Number.isSafeInteger(cached) &&
    cached >= 0 &&
    cached <= usage.inputTokens
    ? cached
    : undefined;
}

export function chatUsage({ usage }: ChatResult) {
  const { inputTokens, outputTokens, reasoningTokens } = usage;
  const cached = cachedReads(usage);
  return {
    prompt_tokens: inputTokens,
    completion_tokens: outputTokens,
    ...(cached !== undefined && {
      prompt_tokens_details: { cached_tokens: cached },
    }),
    ...(reasoningTokens !== undefined && {
      completion_tokens_details: { reasoning_tokens: reasoningTokens },
    }),
    total_tokens: inputTokens + outputTokens,
  };
}
export function openAiStream(
  model: string,
  includeDigest = false,
): ChatStreamFormat {
  const header = {
    id: `chatcmpl-${randomUUID()}`,
    object: FREE_BUYER.chunkObject,
    created: Math.floor(Date.now() / UNITS.millisecondsPerSecond),
    model,
  };
  return {
    open: () => '',
    delta: (content, first, requestDigest, thinking) =>
      sse({
        ...header,
        ...(includeDigest && requestDigest
          ? { [PAID_BUYER.requestDigestField]: requestDigest }
          : {}),
        choices: [
          {
            index: 0,
            delta: {
              ...(first ? { role: FREE_CHAT_ROLES.ASSISTANT } : {}),
              ...(thinking ? { reasoning: content } : { content }),
            },
            finish_reason: null,
          },
        ],
      }),
    // Calls arrive whole at the end: one delta with every call, then the finish reason.
    close: (result) =>
      (result.toolCalls
        ? sse({
            ...header,
            choices: [
              {
                index: 0,
                delta: {
                  role: FREE_CHAT_ROLES.ASSISTANT,
                  tool_calls: openAiCallsOut(result.toolCalls).map(
                    (call, index) => ({ index, ...call }),
                  ),
                },
                finish_reason: null,
              },
            ],
          })
        : '') +
      sse({
        ...header,
        choices: [{ index: 0, delta: {}, finish_reason: result.finishReason }],
        usage: chatUsage(result),
        ...paymentFields(result.payment),
        ...executionFields(result),
      }) +
      `data: ${FREE_BUYER.streamDone}\n\n`,
    // A seller that could not continue adds its reason and, when known, the completion tokens delivered.
    error: (code, stop, payment) =>
      sse({
        error: {
          message: slowSellerMessage(stop) ?? chatErrorReason(code) ?? code,
          type: FREE_BUYER.errorType,
          param: null,
          code,
          ...(stop.reason ? { reason: stop.reason } : {}),
          ...(stop.delivered
            ? { usage: { completion_tokens: stop.delivered.outputTokens } }
            : {}),
          ...paymentFields(payment),
        },
      }),
  };
}

export function replyFreeSseError(
  response: ServerResponse,
  format: ChatStreamFormat,
  code: ChatErrorCode,
  stop: FreeExecutionStop = {},
  payment?: ChatPayment,
) {
  if (response.destroyed || response.writableEnded) return;
  response.end(format.error(code, stop, payment));
}
