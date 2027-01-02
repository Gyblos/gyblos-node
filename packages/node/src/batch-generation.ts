// Recounted complete-response generation on the common lifecycle; no transport or chain access.
import { chargeUsageV2 } from '@gyblos/core/pricing-v2';
import { recountSessionInput } from '@gyblos/core/session-input';
import {
  generateInference,
  validateInferenceInput,
} from '@gyblos/inference/conversation';
import { canonicalJson } from '@gyblos/protocol';
import {
  BatchChannelError,
  batchError,
  batchFail,
  batchRequestMs,
  type BatchExecutionRequest,
} from '@gyblos/protocol/batch-channel';
import {
  BATCH_STREAM,
  type BatchStreamTextEvent,
} from '@gyblos/protocol/batch-stream';
import {
  CONTROL_METERING_MODES,
  OFFER_PRICING_KINDS,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import type { InferenceOfferV2 } from '@gyblos/protocol/control-types';
import { EngineError, refusesOptions } from '@gyblos/protocol/engine';
import { wireUsage } from '@gyblos/protocol/execution-wire';
import type { ExecutionResult } from '@gyblos/protocol/free-execution';
import {
  InferenceError,
  type InferenceResult,
} from '@gyblos/protocol/inference';
import { validateOfferV2Time } from '@gyblos/protocol/offer-v2';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import type {
  SessionRequest,
  SessionSeller,
} from '@gyblos/protocol/payment-session';
import { cacheUsageEnabled } from '@gyblos/protocol/pricing-v2';

import { runBatchSellerExecution } from './batch-session';
import { createBatchStreamOutput } from './batch-stream-output';
import {
  SELLER_CHANNEL_DIAGNOSTICS as CHANNEL,
  SELLER_ENGINE_FAILURE,
} from './constants';
import {
  boundDeclaredUsage,
  declaredCharge,
  leavesOutUndelivered,
} from './declared-usage';
import { answerMs, answerPulse, outOfTime } from './paid-answer-time';
import { sellerModelFailed, sellerStep } from './seller-channel-diagnostics';
import { servesOptions } from './seller-offer';
import type { LiveSellerOffer } from './seller-offer-set';
import {
  generateUntilStopped,
  runningUsage,
  stoppedResult,
  uncountedAnswer,
} from './stopped-generation';

export function checkBatchOfferTime(offer: InferenceOfferV2, now: number) {
  try {
    validateOfferV2Time(offer, now);
  } catch (error) {
    throw batchError(error);
  }
}
export function batchLiveOffer(
  offer: InferenceOfferV2,
  offers: readonly LiveSellerOffer[],
  now: number,
  opening = false,
) {
  checkBatchOfferTime(offer, now);
  const live = offers.find(
    (value) =>
      canonicalJson(value.selection) === canonicalJson(offer.selection),
  );
  if (
    !live ||
    live.offer.kind !== OFFER_PRICING_KINDS.PAID ||
    canonicalJson(live.model) !== canonicalJson(offer.model) ||
    canonicalJson(live.capabilities) !== canonicalJson(offer.capabilities) ||
    live.meter.mode !== offer.meteringMode ||
    !live.offer.reasoning.includes(offer.reasoning) ||
    !servesOptions(live.offer, offer)
  )
    return batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
  const readiness = live.readiness();
  const ready = readiness.observedAt <= now && readiness.validUntil > now;
  if (readiness.busy && !(opening && ready))
    return batchFail(PAID_EXECUTION_CODES.BUSY);
  if (!ready) return batchFail(PAID_EXECUTION_CODES.ENGINE);
  return live;
}
export interface BatchStop {
  halt?: AbortSignal;
  delivered?: () => { text: string };
}
export async function generateBatch(
  request: BatchExecutionRequest,
  pending: SessionRequest,
  session: SessionSeller,
  peer: string,
  live: LiveSellerOffer,
  now: () => number,
  signal: AbortSignal,
  onDelta?: (
    text: string,
    check: () => void,
    event: BatchStreamTextEvent,
  ) => Promise<void>,
  generated?: (duration: number) => void,
  onFragment?: () => Promise<void>,
  stop: BatchStop = {},
  recounted?: Awaited<ReturnType<typeof recountSessionInput>>,
) {
  const { input, inputTokens } =
    recounted ??
    (await recountSessionInput(request.quote, request.input, live.meter, peer));
  try {
    validateInferenceInput(input, live.engine, live.meter);
  } catch (error) {
    throw batchError(error);
  }
  const run = await runBatchSellerExecution<ExecutionResult>({
    seller: session,
    request: pending,
    peer,
    now,
    signal,
    verify: async () => void batchLiveOffer(request.quote.offer, [live], now()),
    outputTokens: request.input.maxTokens,
    deadline: Math.min(
      session.snapshot().expiresAt,
      now() + batchRequestMs(request.input),
    ),
    errors: {
      timeout: () => new BatchChannelError(PAID_EXECUTION_CODES.TIMEOUT),
      cancelled: () => new BatchChannelError(PAID_EXECUTION_CODES.CANCELLED),
    },
    nothing: { inputTokens, outputTokens: 0, completed: false },
    charge: (outcome) => {
      if (!outcome.outputTokens) return '0';
      if (live.meter.mode === CONTROL_METERING_MODES.DECLARED)
        return declaredCharge(outcome, request.quote.offer);
      return String(chargeUsageV2(outcome, request.quote.offer.prices));
    },
    open: (window) =>
      batchGeneration(
        live,
        {
          input,
          inputTokens,
          offer: request.quote.offer,
        },
        window,
        onDelta,
        generated,
        onFragment,
        stop,
        (answer) => live.estimate?.learn(peer, input, answer, answer.usage),
      ),
  });
  if ('error' in run.generated) {
    const { error } = run.generated;
    if (error instanceof BatchChannelError) throw error;
    if (!signal.aborted && !stop.halt?.aborted) sellerModelFailed();
    if (error instanceof InferenceError) throw batchError(error);
    if (signal.aborted) return batchFail(PAID_EXECUTION_CODES.CANCELLED);
    throw engineRefusal(input, error, live.engine);
  }
  return { value: run.generated.value, bill: run.settlement };
}

function engineRefusal(
  input: BatchExecutionRequest['input'],
  error: unknown,
  engine: LiveSellerOffer['engine'],
) {
  const refusal = new BatchChannelError(
    refusesOptions(input, error, engine)
      ? PAID_EXECUTION_CODES.UNSUPPORTED
      : PAID_EXECUTION_CODES.ENGINE,
  );
  return error instanceof EngineError
    ? Object.defineProperty(refusal, SELLER_ENGINE_FAILURE, {
        value: error.code,
      })
    : refusal;
}
function boundedMeter(
  live: LiveSellerOffer,
  input: BatchExecutionRequest['input'],
) {
  // A declared bill is held to the bounds the buyer checks before the shared pipeline validates it, so a
  // provider count past maxTokens is capped instead of failing an answer that was delivered. A delivery
  // whose byte floor exceeds maxTokens has no bill and fails as an invalid response.
  return live.meter.mode === CONTROL_METERING_MODES.DECLARED
    ? {
        ...live.meter,
        usage: (...args: Parameters<typeof live.meter.usage>) => {
          const [text, , , toolCalls, reasoning] = args;
          const usage = live.meter.usage(...args);
          if (!usage) return undefined;
          const counted = {
            text,
            ...(reasoning ? { reasoning } : {}),
            ...(toolCalls ? { toolCalls: [...toolCalls] } : {}),
            usage,
          };
          const billed = boundDeclaredUsage(input, counted);
          if (billed && leavesOutUndelivered(counted, billed))
            live.onUndeliveredUnbilled?.();
          return billed;
        },
      }
    : live.meter;
}
interface AnswerSteps {
  live: LiveSellerOffer;
  input: BatchExecutionRequest['input'];
  inputTokens: number;
  offer: InferenceOfferV2;
  check: () => void;
  output: ReturnType<typeof createBatchStreamOutput>;
  running: ReturnType<typeof runningUsage>;
  onGenerated?: (duration: number) => void;
  onFragment?: () => Promise<void>;
  pulse: ReturnType<typeof answerPulse>;
  learn: (answer: InferenceResult) => void;
}
function completeAnswer({
  live,
  input,
  inputTokens,
  offer,
  check,
  output,
  running,
  onGenerated,
  onFragment,
  pulse,
  learn,
}: AnswerSteps) {
  let emitted = false;
  let emittedReasoning = false;
  const uncounted = uncountedAnswer(live, input, running);
  return async (
    signal: AbortSignal,
    write: (delivery: () => Promise<void>) => Promise<void>,
  ) => {
    const deliver = async (delivery: () => Promise<void>) => {
      await pulse.settled();
      await write(delivery);
    };
    check();
    const generated = await generateInference({
      engine: live.engine,
      input,
      inputTokens,
      cacheUsage: cacheUsageEnabled(offer),
      meter: boundedMeter(live, input),
      contextTokens: live.model.contextTokens,
      reasoning: input.reasoning,
      signal,
      check,
      generated: onGenerated,
      onRunningUsage: running.onRunningUsage,
      onCachedInput: running.onCachedInput,
      cutReads: (tokens) => running.reads(offer, tokens),
      uncountedUsage: uncounted.usage,
      ...(onFragment
        ? {
            answerMs: answerMs(input),
            onBegan: pulse.began,
            onFragment: () =>
              deliver(() => sellerStep(CHANNEL.streamPhase, onFragment)),
          }
        : {}),
      onText: async (text) => {
        if (text) emitted = true;
        await deliver(() => output.onText(text));
      },
      onReasoning: async (text) => {
        if (text) emittedReasoning = true;
        await deliver(() => output.onReasoning(text));
      },
    });
    check();
    if (uncounted.counted()) learn(generated);
    if (!emitted && generated.text)
      await deliver(() => output.onText(generated.text));
    const { reasoning } = generated;
    if (!emittedReasoning && reasoning)
      await deliver(() => output.onReasoning(reasoning));
    output.complete(generated.text, reasoning ?? '');
    return generated;
  };
}
// Reuses the paid delivered-prefix tracker; session billing stays in runBatchSellerExecution.
function batchGeneration(
  live: LiveSellerOffer,
  {
    input,
    inputTokens,
    offer,
  }: Pick<AnswerSteps, 'input' | 'inputTokens' | 'offer'>,
  window: { signal: AbortSignal; check: () => void },
  onDelta:
    | ((
        text: string,
        check: () => void,
        event: BatchStreamTextEvent,
      ) => Promise<void>)
    | undefined,
  onGenerated: ((duration: number) => void) | undefined,
  onFragment: (() => Promise<void>) | undefined,
  { halt, delivered }: BatchStop,
  learn: AnswerSteps['learn'],
) {
  const check = () => {
    window.check();
    halt?.throwIfAborted();
  };
  const send = onDelta
    ? (text: string, event: BatchStreamTextEvent) =>
        sellerStep(CHANNEL.streamPhase, () =>
          onDelta(text, window.check, event),
        )
    : undefined;
  const output = createBatchStreamOutput(
    live.meter,
    input.maxTokens,
    window.signal,
    send ? (text) => send(text, BATCH_STREAM.events.DELTA) : async () => {},
    check,
    send ? (text) => send(text, BATCH_STREAM.events.REASONING) : undefined,
  );
  const received = delivered ?? output.delivered;
  const running = runningUsage(received);
  const pulse = answerPulse(onFragment);
  return {
    stop: output.stop,
    generate: () =>
      generateUntilStopped({
        signal: window.signal,
        halt,
        stopped: () =>
          stoppedResult(
            live,
            input,
            inputTokens,
            received(),
            running,
            offer,
            outOfTime(halt),
          ),
        generate: completeAnswer({
          live,
          input,
          inputTokens,
          offer,
          check: window.check,
          output,
          running,
          onGenerated,
          onFragment,
          pulse,
          learn,
        }),
      }).finally(pulse.close),
    measure: (
      generated: import('@gyblos/inference').Generated<ExecutionResult>,
    ) =>
      'value' in generated
        ? { ...wireUsage(generated.value.usage), completed: true }
        : { inputTokens, outputTokens: 0, completed: false },
  };
}
