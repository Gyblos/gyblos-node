// What every adapter for a hosted provider API shares: routes under the offer's base URL, JSON objects
// and provider counts that fail as the Engine port classifies them, an error body read only for its
// type, the generation deadline and the delivery of each visible fragment. Pure; web APIs only.
import { generationDeadlineMs } from '@gyblos/config';
import { answerBudgetBytes } from '@gyblos/protocol/batch-channel';
import {
  ENGINE_ERROR_CODES,
  type EngineDoneReason,
} from '@gyblos/protocol/constants';
import {
  EngineError,
  engineToolConversation,
  type EngineInput,
} from '@gyblos/protocol/engine';
import { idleTimeout } from '@gyblos/runtime/idle-timeout';

import {
  BoundFailure,
  BrokenStream,
  callerCallback,
  FrameFailure,
  type EngineAttempt,
} from './engine-failures';
import { boundedText } from './engine-http';

export type JsonFields = Record<string, unknown>;

const NANOSECONDS_PER_MILLISECOND = 1_000_000;

export const isJsonFields = (value: unknown): value is JsonFields =>
  !!value && typeof value === 'object' && !Array.isArray(value);

// A JSON object, or a malformed frame.
export function jsonFields(text: string): JsonFields {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new BrokenStream();
  }
  if (!isJsonFields(value)) throw new FrameFailure();
  return value;
}

// A path under the base URL, which keeps every segment of the base.
export function providerRoute(base: string, path: string) {
  return new URL(path, base.endsWith('/') ? base : `${base}/`);
}

// A token count the provider declared; anything else is an invalid response.
export function providerCount(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new EngineError(ENGINE_ERROR_CODES.INVALID_RESPONSE);
  return value;
}

export const cachedInput = (value: unknown, inputTokens: number) =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  value >= 0 &&
  value <= inputTokens
    ? value
    : undefined;

export function reportCachedInput(
  { onCachedInput }: Pick<EngineInput, 'onCachedInput'>,
  value: unknown,
  inputTokens: number,
) {
  const tokens = cachedInput(value, inputTokens);
  if (tokens !== undefined && inputTokens) onCachedInput?.(tokens);
}

// The `error` object of a refused request's body, read within maxBytes and never kept; undefined when
// the body is unreadable or has none.
export async function errorFields(response: Response, maxBytes: number) {
  try {
    const error = jsonFields(await boundedText(response, maxBytes)).error;
    return isJsonFields(error) ? error : undefined;
  } catch {
    return undefined;
  }
}

// The ending a provider named, looked up in the adapter's own table; any other ending (a filter, a tool
// call, a refusal) is not a served completion.
export function doneReasonFrom(
  table: Readonly<Record<string, EngineDoneReason>>,
  value: unknown,
): EngineDoneReason {
  const reason =
    typeof value === 'string' && Object.hasOwn(table, value)
      ? table[value]
      : undefined;
  if (!reason) throw new FrameFailure();
  return reason;
}

// One streamed piece of visible text: a string without lone surrogates, never after the ending.
export function visibleFragment(value: unknown, finished: boolean) {
  if (
    typeof value !== 'string' ||
    /[\uD800-\uDFFF]/u.test(value) ||
    (value && finished)
  )
    throw new FrameFailure();
  return value;
}

// Checks the output limit (the offer's context) and the conversation before any call, then joins the
// caller's signal with the generation deadline. Programming errors come first, as the Engine port orders
// them.
export function generationAttempt(
  input: EngineInput,
  limits: { maxOutputTokens: number; timeoutMs: number },
) {
  if (
    !Number.isSafeInteger(input.maxTokens) ||
    input.maxTokens < 1 ||
    input.maxTokens > limits.maxOutputTokens
  )
    throw new Error('Invalid output token limit.');
  // Text, or with tools and tool turns for the engines that map them to their provider.
  const messages = engineToolConversation(input);
  input.signal?.throwIfAborted();
  const idle = new AbortController();
  const deadline = idle.signal;
  const silence = (ceilingMs?: number) =>
    generationDeadlineMs(
      limits.timeoutMs,
      input.maxTokens,
      input.inputTokens,
      ceilingMs,
    );
  const firstMs = silence();
  const answeringMs = input.tools ? silence(input.answerMs) : firstMs;
  const timer = idleTimeout(() => idle.abort(), firstMs);
  let begun = false;
  const attempt: EngineAttempt = {
    progress: () => timer.refresh(answeringMs),
    began() {
      if (begun) return;
      begun = true;
      if (answeringMs > firstMs) timer.refresh(answeringMs);
      input.onBegan?.();
    },
    caller: input.signal,
    deadline,
    fragments: 0,
  };
  const signal = AbortSignal.any([
    deadline,
    ...(input.signal ? [input.signal] : []),
  ]);
  return {
    messages,
    attempt,
    signal,
    close: timer.close,
    started: performance.now(),
  };
}

export const answerStream = (
  stream: { eventCharacters: number; streamCharacters: number },
  { maxTokens }: Pick<EngineInput, 'maxTokens'>,
) => ({
  ...stream,
  streamCharacters: answerBudgetBytes(stream.streamCharacters, maxTokens),
});

export const elapsedNanoseconds = (started: number) =>
  Math.round((performance.now() - started) * NANOSECONDS_PER_MILLISECOND);

// Appends one visible fragment within maxCharacters, then hands it to the caller's callbacks.
export async function deliverText(
  fragment: string,
  state: { text: string },
  maxCharacters: number,
  input: EngineInput,
  signal: AbortSignal,
  attempt: EngineAttempt,
) {
  state.text += fragment;
  if (state.text.length > maxCharacters) throw new BoundFailure();
  attempt.fragments++;
  await providerProgress(input, attempt);
  signal.throwIfAborted();
  const onText = input.onText;
  await callerCallback(attempt, onText && (() => onText(fragment)));
  signal.throwIfAborted();
}

export async function providerProgress(
  input: EngineInput,
  attempt: EngineAttempt,
) {
  attempt.progress?.();
  await callerCallback(attempt, input.onFragment);
}
