// The tool calls a provider streamed, assembled and checked the same way for every engine: each names an
// offered tool, has an id and a JSON object for its arguments. A malformed call is a frame failure, so
// provider text never reaches an error.
import {
  ENGINE_DONE_REASONS,
  type EngineDoneReason,
} from '@gyblos/protocol/constants';
import {
  asksOneToolCall,
  type RequestOptions,
} from '@gyblos/protocol/request-options';
import {
  jsonObjectText,
  TOOL_CALLS_DONE,
  TOOL_LIMITS,
  toolName,
  type ToolCall,
  type ToolDefinition,
} from '@gyblos/protocol/tools';

import { DECLARED_ESTIMATE, TEXT_TOKENS } from './constants';
import { FrameFailure } from './engine-failures';
import { textTokenBounds } from './text-tokens';

export interface PartialToolCall {
  id: string;
  name: string;
  arguments: string;
}

export function finishedToolCalls(
  calls: readonly PartialToolCall[],
  tools: readonly ToolDefinition[] = [],
): ToolCall[] {
  try {
    return calls.map((call) => {
      const name = toolName(call.name);
      if (!call.id || !tools.some((tool) => tool.name === name))
        throw new FrameFailure();
      return {
        id: call.id,
        name,
        arguments: jsonObjectText(call.arguments || '{}'),
      };
    });
  } catch {
    throw new FrameFailure();
  }
}

function isWhole(json: string) {
  if (!json.trimEnd().endsWith('}')) return false;
  try {
    JSON.parse(json);
    return true;
  } catch {
    return false;
  }
}

export function firstCallEnded(
  input: { options?: RequestOptions },
  [first, second]: readonly PartialToolCall[],
  finish?: string,
  inOrder = false,
) {
  if (!first || !second || !asksOneToolCall(input)) return false;
  if (finish === TOOL_CALLS_DONE) return true;
  return first.arguments
    ? isWhole(first.arguments)
    : inOrder && !!second.arguments;
}

interface CountedOutput {
  additionalOutputTokens?: number;
  outputTokens: number;
  reasoningTokens?: number;
}

interface EndedAnswer<Usage extends CountedOutput> {
  finish: EngineDoneReason | typeof TOOL_CALLS_DONE;
  text: string;
  reasoning?: string;
  calls: readonly PartialToolCall[];
  tools?: readonly ToolDefinition[];
  usage: Usage;
  maxTokens: number;
  options?: RequestOptions;
}

function weigh(text: string) {
  const sample = text.slice(0, TEXT_TOKENS.weighedLetters);
  const { credible, likely } = textTokenBounds(sample);
  const times = text.length / Math.max(1, sample.length);
  return { credible: credible * times, likely: Math.ceil(likely * times) };
}

function deliveredTokens({
  text,
  reasoning = '',
  calls,
  usage,
}: EndedAnswer<CountedOutput>) {
  const received = reasoning + text;
  const delivered = weigh(received);
  const withheld = weigh(
    calls.map((call) => call.name + call.arguments).join(''),
  ).credible;
  const share = delivered.credible / Math.max(1, delivered.credible + withheld);
  const hidden = reasoning ? 0 : (usage.reasoningTokens ?? 0);
  const counted = Math.round((usage.outputTokens - hidden) * share);
  const fewest = Math.ceil(
    new TextEncoder().encode(received).length /
      DECLARED_ESTIMATE.mostBytesPerToken,
  );
  const charged = Math.max(fewest, Math.min(counted, delivered.likely));
  return Math.max(1, Math.min(usage.outputTokens, charged));
}

function firstCallAnswer<Usage extends CountedOutput>(
  { finish, tools, usage }: EndedAnswer<Usage>,
  first: PartialToolCall,
) {
  return {
    ...(oversized(first)
      ? { finishReason: ENGINE_DONE_REASONS.LENGTH }
      : {
          finishReason: finish,
          toolCalls: finishedToolCalls([first], tools),
        }),
    usage,
    uncounted: true as const,
  };
}

const oversized = (call: PartialToolCall) =>
  new TextEncoder().encode(call.arguments).length > TOOL_LIMITS.jsonBytes;

export function endedToolAnswer<Usage extends CountedOutput>(
  answer: EndedAnswer<Usage>,
) {
  const { finish, calls, tools, usage, maxTokens } = answer;
  if (!calls.length) {
    if (finish === TOOL_CALLS_DONE) throw new FrameFailure();
    return { finishReason: finish, usage };
  }
  const cut = () => {
    const outputTokens = deliveredTokens(answer);
    const extra =
      (usage.additionalOutputTokens ?? 0) + (usage.outputTokens - outputTokens);
    return {
      finishReason: ENGINE_DONE_REASONS.LENGTH,
      usage: {
        ...usage,
        reasoningTokens: answer.reasoning ? usage.reasoningTokens : undefined,
        ...(extra > 0 && { additionalOutputTokens: extra }),
        outputTokens,
      },
    };
  };
  if (finish === ENGINE_DONE_REASONS.LENGTH) return cut();
  if (finish !== TOOL_CALLS_DONE) throw new FrameFailure();
  const [first, second] = calls;
  if (first && second && asksOneToolCall(answer))
    return firstCallAnswer(answer, first);
  if (calls.some(oversized)) return cut();
  try {
    return {
      finishReason: finish,
      toolCalls: finishedToolCalls(calls, tools),
      usage,
    };
  } catch (error) {
    if (usage.outputTokens >= maxTokens) return cut();
    throw error;
  }
}
