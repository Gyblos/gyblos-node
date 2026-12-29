// One conversation pipeline for every economic policy: capability checks, generation and independently
// verifiable usage. Financial admission, delivered-prefix tracking and wire errors stay with callers.
import { cachedInput } from '@gyblos/core/engine-provider';
import { isConversation, type ChatMessage } from '@gyblos/protocol/chat';
import {
  CONTROL_METERING_MODES,
  ENGINE_ERROR_CODES,
  REASONING_LEVELS,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';
import {
  EngineError,
  type ChatTokenizer,
  type Engine,
  type EngineInput,
  type EngineResult,
  type EngineUsage,
} from '@gyblos/protocol/engine';
import { parseExecutionResult } from '@gyblos/protocol/execution-wire';
import {
  INFERENCE_CODES,
  InferenceError,
  inferenceNeedsTools,
  type InferenceBuildInput,
  type InferenceMeter,
  type InferenceResult,
} from '@gyblos/protocol/inference';
import { countedTools } from '@gyblos/protocol/request-options';
import {
  checkToolCalls,
  checkToolInput,
  isToolConversation,
} from '@gyblos/protocol/tools';

export function validateInferenceInput(
  input: InferenceBuildInput,
  engine: Pick<Engine, 'supportsTools'>,
  meter: Pick<InferenceMeter, 'supportsToolCalls'>,
): void {
  const tools = inferenceNeedsTools(input);
  if (
    tools
      ? !engine.supportsTools?.() ||
        meter.supportsToolCalls !== true ||
        !isToolConversation(input.messages)
      : !isConversation(input.messages as readonly ChatMessage[])
  )
    throw new InferenceError(INFERENCE_CODES.UNSUPPORTED);
}
export function prepareInference(
  input: InferenceBuildInput,
  options: {
    engine: Pick<Engine, 'supportsTools'>;
    meter: InferenceMeter;
    contextTokens: number;
  },
): number {
  validateInferenceInput(input, options.engine, options.meter);
  let tokens: number;
  try {
    checkToolInput(input);
    tokens = options.meter.chat(
      input.messages,
      options.meter.mode === CONTROL_METERING_MODES.DECLARED
        ? countedTools(input)
        : input.tools,
      input.toolChoice,
    );
  } catch {
    throw new InferenceError(INFERENCE_CODES.UNSUPPORTED);
  }
  if (
    !Number.isSafeInteger(tokens) ||
    tokens < 0 ||
    tokens + input.maxTokens > options.contextTokens
  )
    throw new InferenceError(INFERENCE_CODES.LIMIT);
  return tokens;
}
interface GenerationOptions {
  engine: Engine;
  cacheUsage?: boolean;
  input: InferenceBuildInput;
  meter: InferenceMeter;
  contextTokens: number;
  inputTokens: number;
  signal: AbortSignal;
  onText?: (text: string) => Promise<void>;
  onReasoning?: (text: string) => Promise<void>;
  reasoning?: ReasoningLevel;
  check?: () => void;
  generated?: (durationNs: number) => void;
  onFinalUsage?: (usage: InferenceResult['usage']) => void;
  onFragment?: () => Promise<void>;
  answerMs?: number;
  onBegan?: () => void;
  onRunningUsage?: EngineInput['onRunningUsage'];
  onCachedInput?: EngineInput['onCachedInput'];
  cutReads?: (
    inputTokens: number,
  ) => Pick<InferenceResult['usage'], 'cachedInputTokens'>;
  uncountedUsage?: (
    result: Omit<InferenceResult, 'usage'>,
  ) => InferenceResult['usage'] | undefined;
}
export async function generateInference(
  options: GenerationOptions,
): Promise<InferenceResult> {
  options.signal.throwIfAborted();
  options.check?.();
  const level = options.reasoning ?? REASONING_LEVELS.OFF;
  let reportedCache: number | undefined;
  const output = await options.engine.generate({
    ...(options.cacheUsage && {
      onCachedInput(tokens: number) {
        reportedCache = tokens;
        options.onCachedInput?.(tokens);
      },
    }),
    messages: options.input.messages,
    maxTokens: options.input.maxTokens,
    reasoning: level,
    inputTokens: options.inputTokens,
    ...(options.input.tools ? { tools: options.input.tools } : {}),
    ...(options.input.toolChoice
      ? { toolChoice: options.input.toolChoice }
      : {}),
    ...(options.input.options ? { options: options.input.options } : {}),
    signal: options.signal,
    ...(options.onFragment && { onFragment: options.onFragment }),
    ...(options.answerMs && { answerMs: options.answerMs }),
    ...(options.onBegan && { onBegan: options.onBegan }),
    ...(options.onRunningUsage && { onRunningUsage: options.onRunningUsage }),
    ...(options.onFinalUsage &&
      options.meter.mode === CONTROL_METERING_MODES.DECLARED && {
        onFinalMetering(generated: string, reported: EngineUsage) {
          const usage = options.meter.usage(
            generated,
            reported,
            options.inputTokens,
          );
          if (validUsage(options, usage))
            options.onFinalUsage?.(
              withCache(options, usage, reported, reportedCache),
            );
        },
      }),
    ...(options.onText ? { onText: options.onText } : {}),
    ...(options.onReasoning ? { onReasoning: options.onReasoning } : {}),
  });
  options.signal.throwIfAborted();
  options.check?.();
  try {
    options.generated?.(output.usage.outputDurationNs);
  } catch {
    /* Observation never changes execution or charging. */
  }
  return checkedResult(options, output, level, reportedCache);
}

function withCache(
  options: GenerationOptions,
  usage: InferenceResult['usage'],
  reported: EngineUsage,
  reads = reported.cachedInputTokens,
): InferenceResult['usage'] {
  const { cachedInputTokens: _unverified, ...measured } = usage;
  const valid = options.cacheUsage
    ? cachedInput(reads, reported.inputTokens)
    : undefined;
  return valid === undefined
    ? measured
    : { ...measured, cachedInputTokens: Math.min(valid, usage.inputTokens) };
}

function checkedResult(
  options: GenerationOptions,
  output: EngineResult,
  level: ReasoningLevel,
  reportedCache: number | undefined,
): InferenceResult {
  let result: InferenceResult;
  try {
    result = parseExecutionResult(
      {
        text: output.text,
        usage: { inputTokens: options.inputTokens, outputTokens: 0 },
        finishReason: output.finishReason,
        ...(output.toolCalls ? { toolCalls: output.toolCalls } : {}),
        ...(output.reasoning !== undefined
          ? { reasoning: output.reasoning }
          : {}),
      },
      { reasoning: level !== REASONING_LEVELS.OFF },
    );
    checkToolCalls(options.input, result.toolCalls);
  } catch {
    throw new EngineError(ENGINE_ERROR_CODES.INVALID_RESPONSE);
  }
  const declared = options.meter.mode === CONTROL_METERING_MODES.DECLARED;
  let usage: InferenceResult['usage'] | undefined;
  try {
    usage =
      declared && output.uncounted && options.uncountedUsage
        ? options.uncountedUsage(result)
        : options.meter.usage(
            result.text,
            output.usage,
            options.inputTokens,
            result.toolCalls,
            result.reasoning,
          );
  } catch {
    throw new EngineError(ENGINE_ERROR_CODES.INVALID_RESPONSE);
  }
  if (!validUsage(options, usage)) {
    if (!declared) throw new InferenceError(INFERENCE_CODES.LIMIT);
    throw new EngineError(ENGINE_ERROR_CODES.INVALID_RESPONSE);
  }
  return {
    ...result,
    usage:
      output.uncounted && options.cutReads
        ? { ...usage, ...options.cutReads(usage.inputTokens) }
        : withCache(options, usage, output.usage, reportedCache),
  };
}
function validUsage(
  options: GenerationOptions,
  usage: InferenceResult['usage'] | undefined,
): usage is InferenceResult['usage'] {
  return (
    !!usage &&
    Number.isSafeInteger(usage.inputTokens) &&
    usage.inputTokens >= 0 &&
    Number.isSafeInteger(usage.outputTokens) &&
    usage.outputTokens >= 0 &&
    usage.outputTokens <= options.input.maxTokens &&
    usage.inputTokens + usage.outputTokens <= options.contextTokens
  );
}
function checkedReads({
  inputTokens,
  cachedInputTokens,
}: InferenceResult['usage']) {
  if (cachedInputTokens === undefined) return {};
  if (cachedInput(cachedInputTokens, inputTokens) === undefined)
    throw new InferenceError(INFERENCE_CODES.INVALID);
  return { cachedInputTokens };
}
export function verifyInferenceUsage(
  input: InferenceBuildInput,
  result: InferenceResult,
  meter: ChatTokenizer,
): InferenceResult['usage'] {
  if ((inferenceNeedsTools(input) || result.toolCalls) && !meter.output)
    throw new InferenceError(INFERENCE_CODES.UNSUPPORTED);
  try {
    checkToolCalls(input, result.toolCalls);
  } catch {
    throw new InferenceError(INFERENCE_CODES.INVALID);
  }
  const inputTokens = meter.chat(input.messages, input.tools, input.toolChoice);
  const outputTokens = result.toolCalls?.length
    ? meter.output!(result.text, result.toolCalls)
    : meter.count(result.text);
  if (
    !Number.isSafeInteger(inputTokens) ||
    inputTokens < 0 ||
    !Number.isSafeInteger(outputTokens) ||
    outputTokens < 0 ||
    outputTokens > input.maxTokens ||
    inputTokens !== result.usage.inputTokens ||
    outputTokens !== result.usage.outputTokens
  )
    throw new InferenceError(INFERENCE_CODES.INVALID);
  return { inputTokens, outputTokens, ...checkedReads(result.usage) };
}

export function verifyInferenceClaim(
  input: InferenceBuildInput,
  usage: InferenceResult['usage'],
  meter: ChatTokenizer,
): InferenceResult['usage'] {
  if (inferenceNeedsTools(input) && !meter.output)
    throw new InferenceError(INFERENCE_CODES.UNSUPPORTED);
  const inputTokens = meter.chat(input.messages, input.tools, input.toolChoice);
  if (
    !Number.isSafeInteger(inputTokens) ||
    inputTokens !== usage.inputTokens ||
    !Number.isSafeInteger(usage.outputTokens) ||
    usage.outputTokens < 0 ||
    usage.outputTokens > input.maxTokens
  )
    throw new InferenceError(INFERENCE_CODES.INVALID);
  return {
    inputTokens,
    outputTokens: usage.outputTokens,
    ...checkedReads(usage),
  };
}

// A nonterminal checkpoint includes the space proving the preceding prefix is stable, but does not
// bill that guard space yet. Only tokenizer-certified boundaries can authorize intermediate usage.
export function verifyInferencePrefix(
  input: InferenceBuildInput,
  text: string,
  meter: ChatTokenizer,
): InferenceResult['usage'] {
  if (!meter.stablePrefix || !text.endsWith(' '))
    throw new InferenceError(INFERENCE_CODES.UNSUPPORTED);
  const prefix = meter.stablePrefix(text);
  const inputTokens = meter.chat(input.messages, input.tools, input.toolChoice);
  if (
    prefix.characters !== text.length - 1 ||
    !Number.isSafeInteger(inputTokens) ||
    inputTokens < 0 ||
    !Number.isSafeInteger(prefix.tokens) ||
    prefix.tokens <= 0 ||
    prefix.tokens > input.maxTokens
  )
    throw new InferenceError(INFERENCE_CODES.INVALID);
  return { inputTokens, outputTokens: prefix.tokens };
}
