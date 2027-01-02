// OpenAI-compatible chat completions (vLLM, LM Studio, llama.cpp, Ollama's /v1, OpenRouter, OpenAI) as the protocol
// Engine port: one user message to the configured upstream model, streamed with the provider's usage.
// Identity is the model name only. The optional API key travels only in the Authorization header of
// requests to the offer's base URL, which never follow redirects. Failures follow the Engine port
// contract in @gyblos/protocol/engine; provider bodies, headers and text never reach them.
import { HTTP_STATUS } from '@gyblos/config';
import {
  BoundFailure,
  BrokenStream,
  callerCallback,
  engineFailure,
  FrameFailure,
  statusFailure,
  type EngineAttempt,
} from '@gyblos/core/engine-failures';
import { boundedText, serverSentData } from '@gyblos/core/engine-http';
import {
  answerStream,
  deliverText,
  doneReasonFrom,
  errorFields,
  generationAttempt,
  isJsonFields,
  jsonFields,
  providerCount,
  providerProgress,
  providerRoute,
  visibleFragment,
  type JsonFields,
} from '@gyblos/core/engine-provider';
import { endedToolAnswer, firstCallEnded } from '@gyblos/core/engine-tools';
import {
  ENGINE_DONE_REASONS,
  ENGINE_ERROR_CODES,
  MODEL_IDENTITIES,
  REASONING_LEVELS,
  type EngineDoneReason,
} from '@gyblos/protocol/constants';
import {
  EngineError,
  type Engine,
  type EngineInput,
  type EngineResult,
} from '@gyblos/protocol/engine';
import { TOOL_CALLS_DONE } from '@gyblos/protocol/tools';

import {
  OPENAI_FINISH_REASONS,
  OPENAI_LIMITS,
  OPENAI_QUOTA_CODE,
  OPENAI_ROUTES,
  OPENAI_RUNNING_COUNTS_OWNER,
  OPENAI_STREAM_END,
  OPENAI_TIMEOUTS,
  type OpenAiThinkingSwitch,
} from './constants';
import { contentOf } from './content';
import { completionRequest } from './request';
import { applyToolDeltas } from './tools';
import {
  endAtFirstCall,
  finalUsageOf,
  readUsage,
  runningCount,
  usageOf,
  type CountedCalls,
} from './usage';

export interface OpenAiEngineSettings {
  // The API base, ending in its version (https://api.example.com/v1).
  base: string;
  // The model name the provider expects.
  model: string;
  // The model's context size from config.toml; the API does not report it.
  contextTokens: number;
  apiKey?: string;
  // True when the seller recounts this model's output with its pinned public tokenizer.
  recountable: boolean;
  thinking?: OpenAiThinkingSwitch;
  sendsOneToolCall?: boolean;
  promptCache?: boolean;
  streamOptions?: boolean;
}

export interface OpenAiOptions {
  generationTimeoutMs?: number;
  describeTimeoutMs?: number;
}

const HTTP_TOO_MANY_REQUESTS = 429;

interface RunningCounts {
  enabled?: boolean;
}

export function authorization(
  settings: Pick<OpenAiEngineSettings, 'apiKey'>,
): Record<string, string> {
  return settings.apiKey ? { authorization: `Bearer ${settings.apiKey}` } : {};
}

// Compatible servers name the same two endings differently.
const FINISH_REASONS: Readonly<Record<string, EngineDoneReason>> =
  OPENAI_FINISH_REASONS;
// The endings that mean the model called tools (function_call is the legacy name).
const TOOL_FINISHES = ['tool_calls', 'function_call'];

// A refused request: an account without credit is quota exhaustion, any other status maps as usual.
// OpenAI-compatible servers report it only with 429, so only that body is read, for its error code,
// within a bound, and never kept; any other body is discarded unread.
async function refusal(response: Response) {
  if (response.status === HTTP_TOO_MANY_REQUESTS) {
    const error = await errorFields(response, OPENAI_LIMITS.errorBytes);
    if (error?.code === OPENAI_QUOTA_CODE || error?.type === OPENAI_QUOTA_CODE)
      return new EngineError(ENGINE_ERROR_CODES.QUOTA_EXHAUSTED);
  } else await response.body?.cancel().catch(() => {});
  return statusFailure(response.status);
}

async function describeModel(
  settings: OpenAiEngineSettings,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  running: RunningCounts,
) {
  const deadline = AbortSignal.timeout(timeoutMs);
  const attempt: EngineAttempt = { deadline, fragments: 0 };
  try {
    const response = await fetchImpl(
      providerRoute(settings.base, OPENAI_ROUTES.models),
      {
        redirect: 'error',
        headers: authorization(settings),
        signal: deadline,
      },
    );
    if (!response.ok) throw await refusal(response);
    const data = jsonFields(
      await boundedText(response, OPENAI_LIMITS.modelsBytes),
    ).data;
    const listed: unknown = Array.isArray(data)
      ? data.find((item) => isJsonFields(item) && item.id === settings.model)
      : undefined;
    if (!isJsonFields(listed))
      throw new EngineError(ENGINE_ERROR_CODES.UNAVAILABLE);
    running.enabled ??= listed.owned_by === OPENAI_RUNNING_COUNTS_OWNER;
    return { name: settings.model, contextTokens: settings.contextTokens };
  } catch (error) {
    throw engineFailure(error, attempt);
  }
}

// What the stream has said so far; a completion needs a finish reason and the provider's usage.
interface Completion extends CountedCalls {
  text: string;
  reasoning: string;
  finish?: EngineDoneReason | typeof TOOL_CALLS_DONE;
  toolProgress: boolean;
  calls: { id: string; name: string; arguments: string }[];
}

const hasChoice = ({ choices }: JsonFields) =>
  Array.isArray(choices) && choices.length > 0;

const NO_FRAGMENTS = { text: '', reasoning: '' } as const;

function applyEvent(
  event: JsonFields,
  completion: Completion,
  thinks: boolean,
) {
  if (event.error !== undefined) throw new FrameFailure(true);
  if (isJsonFields(event.usage)) readUsage(completion, event.usage);
  const { choices } = event;
  // Some servers send the final usage alone, without choices.
  if (choices === undefined && isJsonFields(event.usage)) return NO_FRAGMENTS;
  if (!Array.isArray(choices) || choices.length > 1) throw new FrameFailure();
  const choice: unknown = choices[0];
  if (choice === undefined) return NO_FRAGMENTS;
  if (!isJsonFields(choice)) throw new FrameFailure();
  const delta = isJsonFields(choice.delta) ? choice.delta : {};
  const content = contentOf(delta.content);
  const text = visibleFragment(content.text, !!completion.finish);
  const thought =
    content.thought || (delta.reasoning_content ?? delta.reasoning ?? '');
  const reasoning = thinks ? visibleFragment(thought, !!completion.finish) : '';
  completion.toolProgress = applyToolDeltas(delta.tool_calls, completion.calls);
  completion.hidden ||= !thinks && !!thought;
  if (choice.finish_reason !== undefined && choice.finish_reason !== null)
    completion.finish = TOOL_FINISHES.includes(String(choice.finish_reason))
      ? TOOL_CALLS_DONE
      : doneReasonFrom(FINISH_REASONS, choice.finish_reason);
  return { text, reasoning };
}

function boundOutput(completion: Completion, fragment: string) {
  if (
    completion.text.length + completion.reasoning.length + fragment.length >
    OPENAI_LIMITS.outputCharacters
  )
    throw new BoundFailure();
}

async function deliverReasoning(
  fragment: string,
  completion: Completion,
  input: EngineInput,
  signal: AbortSignal,
  attempt: EngineAttempt,
) {
  completion.reasoning += fragment;
  attempt.fragments++;
  await providerProgress(input, attempt);
  signal.throwIfAborted();
  const onReasoning = input.onReasoning;
  await callerCallback(attempt, onReasoning && (() => onReasoning(fragment)));
}

async function readCompletion(
  body: ReadableStream<Uint8Array>,
  input: EngineInput,
  signal: AbortSignal,
  attempt: EngineAttempt,
  started: number,
  { running, strict }: { running: boolean; strict: boolean },
): Promise<EngineResult> {
  const completion: Completion = {
    text: '',
    reasoning: '',
    calls: [],
    toolProgress: false,
    hidden: false,
  };
  const thinks =
    (input.reasoning ?? REASONING_LEVELS.OFF) !== REASONING_LEVELS.OFF;
  for await (const data of serverSentData(
    body,
    answerStream(OPENAI_LIMITS.stream, input),
  )) {
    signal.throwIfAborted();
    attempt.began?.();
    if (data === OPENAI_STREAM_END) break;
    const event = jsonFields(data);
    completion.toolProgress = false;
    const fragments = applyEvent(event, completion, thinks);
    const usage = isJsonFields(event.usage) ? completion.usage : undefined;
    const final = completion.finish && usage && !(running && hasChoice(event));
    if ((strict || input.onFinalMetering) && !final)
      completion.usage = undefined;
    const cut = firstCallEnded(input, completion.calls, completion.finish);
    if (!final || cut) completion.cached = undefined;
    if (final && !cut && completion.usage && input.onFinalMetering) {
      const text = completion.text + fragments.text;
      const reasoning = completion.reasoning + fragments.reasoning;
      const tools = completion.calls
        .map((call) => call.name + call.arguments)
        .join('');
      boundOutput(completion, fragments.text + fragments.reasoning);
      input.onFinalMetering(
        reasoning + text + tools,
        usageOf(completion.usage, started, completion.cached),
      );
    }
    if (!fragments.text && !fragments.reasoning && completion.toolProgress)
      await providerProgress(input, attempt);
    if (thinks && fragments.reasoning) {
      boundOutput(completion, fragments.reasoning);
      await deliverReasoning(
        fragments.reasoning,
        completion,
        input,
        signal,
        attempt,
      );
    }
    if (fragments.text) {
      boundOutput(completion, fragments.text);
      await deliverText(
        fragments.text,
        completion,
        OPENAI_LIMITS.outputCharacters,
        input,
        signal,
        attempt,
      );
    }
    if (usage && !final)
      input.onRunningUsage?.(runningCount(completion, usage, fragments));
    if (cut) endAtFirstCall(completion, input);
    // Finished, then counted by this event: a proxy that keeps the stream open cannot hold a complete
    // answer, and an earlier running count is never taken for the final one.
    if (final || cut) break;
  }
  return resultOf(completion, input, started);
}

function resultOf(
  completion: Completion,
  input: EngineInput,
  started: number,
): EngineResult {
  const { text, reasoning, finish, usage, cached, calls } = completion;
  if (!finish) throw new BrokenStream();
  // Declared usage is the provider's or nothing: a completion without it is not served.
  // So is a completion with neither visible text nor calls: its budget went to hidden reasoning.
  if (!usage || (!text && !reasoning && !calls.length))
    throw new EngineError(ENGINE_ERROR_CODES.INVALID_RESPONSE);
  return {
    text,
    ...(reasoning ? { reasoning } : {}),
    ...endedToolAnswer({
      ...input,
      finish,
      text,
      reasoning,
      calls,
      usage: finalUsageOf(input, { usage, cached }, started),
    }),
  };
}

async function generate(
  settings: OpenAiEngineSettings,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  input: EngineInput,
  running: RunningCounts,
): Promise<EngineResult> {
  const limits = { maxOutputTokens: settings.contextTokens, timeoutMs };
  const generation = generationAttempt(input, limits);
  const { messages, attempt, signal, started, close } = generation;
  try {
    const send = (counts: boolean) =>
      fetchImpl(providerRoute(settings.base, OPENAI_ROUTES.chat), {
        method: 'POST',
        redirect: 'error',
        headers: {
          ...authorization(settings),
          'content-type': 'application/json',
          accept: 'text/event-stream',
        },
        body: JSON.stringify(
          completionRequest(settings, input, messages, counts),
        ),
        signal,
      });
    let counts =
      settings.streamOptions !== false &&
      running.enabled === true &&
      !!input.onRunningUsage;
    let response = await send(counts);
    if (counts && response.status === HTTP_STATUS.badRequest) {
      counts = false;
      await response.body?.cancel().catch(() => {});
      response = await send(counts);
      if (response.ok) running.enabled = false;
    }
    if (!response.ok || !response.body) throw await refusal(response);
    return await readCompletion(
      response.body,
      input,
      signal,
      attempt,
      started,
      { running: counts, strict: settings.streamOptions === false },
    );
  } catch (error) {
    throw engineFailure(error, attempt);
  } finally {
    close();
  }
}

export function createOpenAiEngine(
  settings: OpenAiEngineSettings,
  fetchImpl: typeof fetch = fetch,
  options: OpenAiOptions = {},
): Engine {
  const generationTimeoutMs =
    options.generationTimeoutMs ?? OPENAI_TIMEOUTS.generationMs;
  const describeTimeoutMs =
    options.describeTimeoutMs ?? OPENAI_TIMEOUTS.describeMs;
  const running: RunningCounts = {};
  return {
    capabilities: () => ({
      reportsUsage: true,
      logprobs: false,
      cancellable: true,
      recountable: settings.recountable,
      modelIdentity: MODEL_IDENTITIES.NAME_ONLY,
    }),
    describe: () =>
      describeModel(settings, fetchImpl, describeTimeoutMs, running),
    // Chat completions carry tools natively; whether the model uses them well is the seller's choice.
    supportsTools: () => true,
    sendsOneToolCall: () => settings.sendsOneToolCall === true,
    generate: (input) =>
      generate(settings, fetchImpl, generationTimeoutMs, input, running),
  };
}
