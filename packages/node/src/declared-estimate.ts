import type { Engine, EngineInput } from '@gyblos/protocol/engine';
import type {
  InferenceBuildInput,
  InferenceResult,
} from '@gyblos/protocol/inference';

import { DECLARED_LEARNING } from './constants';

export type Delivered = Pick<
  InferenceResult,
  'text' | 'toolCalls' | 'reasoning'
>;
type Conversation = Pick<EngineInput, 'tools'> &
  Pick<InferenceBuildInput, 'messages'>;

const letterOrDigit = (code: number) =>
  (code >= 48 && code <= 57) ||
  (code >= 65 && code <= 90) ||
  (code >= 97 && code <= 122);
const blank = (code: number) => code === 32 || (code >= 9 && code <= 13);

function repeats(code: number, previous: number) {
  if (code > DECLARED_LEARNING.lastAsciiCode || letterOrDigit(code))
    return false;
  return code === previous || (blank(code) && blank(previous));
}

export function textUnits(text: string) {
  let units = 0;
  let previous = -1;
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    if (!repeats(code, previous))
      units += code >= DECLARED_LEARNING.firstWideCode ? 2 : 1;
    previous = code;
  }
  return units;
}

export const inputUnits = (input: Conversation) =>
  textUnits(
    [
      ...input.messages.map((message) => {
        const calls = 'toolCalls' in message ? message.toolCalls : [];
        return (
          message.content +
          calls.map((call) => call.name + call.arguments).join('')
        );
      }),
      ...(input.tools ?? []).map(
        (tool) => tool.name + (tool.description ?? '') + tool.parameters,
      ),
    ].join('\n'),
  );

export const outputUnits = (result: Delivered) =>
  textUnits(
    (result.reasoning ?? '') +
      result.text +
      (result.toolCalls ?? [])
        .map((call) => call.name + call.arguments)
        .join(''),
  );

function learnedRatio() {
  let units = 0;
  let tokens = 0;
  return {
    learn(sampleUnits: number, sampleTokens: number) {
      if (
        sampleUnits < DECLARED_LEARNING.minSampleUnits ||
        !Number.isSafeInteger(sampleTokens) ||
        sampleTokens < 1
      )
        return;
      if (units >= DECLARED_LEARNING.memoryUnits) {
        units /= 2;
        tokens /= 2;
      }
      units += sampleUnits;
      tokens += Math.min(
        Math.max(
          sampleTokens,
          sampleUnits / DECLARED_LEARNING.maxUnitsPerToken,
        ),
        sampleUnits / DECLARED_LEARNING.minUnitsPerToken,
      );
    },
    tokens: (value: number) =>
      units
        ? Math.round((value * tokens) / units)
        : Math.floor(value / DECLARED_LEARNING.unitsPerToken),
  };
}

export function createDeclaredEstimate() {
  const input = learnedRatio();
  const output = learnedRatio();
  return {
    learn(
      request: Conversation,
      result: Delivered,
      usage: InferenceResult['usage'],
    ) {
      input.learn(inputUnits(request), usage.inputTokens);
      output.learn(
        outputUnits(result),
        result.reasoning
          ? usage.outputTokens
          : usage.outputTokens - (usage.reasoningTokens ?? 0),
      );
    },
    input: (request: Conversation) => input.tokens(inputUnits(request)),
    output: output.tokens,
  };
}
export type DeclaredEstimate = ReturnType<typeof createDeclaredEstimate>;

function conversationOf(input: EngineInput): Conversation {
  return {
    messages: input.messages ?? [{ role: 'user', content: input.prompt }],
    ...(input.tools ? { tools: input.tools } : {}),
  };
}

export function declaredEstimateEngine(engine: Engine) {
  const estimate = createDeclaredEstimate();
  return {
    estimate,
    engine: {
      describe: () => engine.describe(),
      capabilities: () => engine.capabilities(),
      ...(engine.supportsTools
        ? { supportsTools: engine.supportsTools.bind(engine) }
        : {}),
      async generate(input: EngineInput) {
        const result = await engine.generate(input);
        estimate.learn(conversationOf(input), result, result.usage);
        return result;
      },
    } satisfies Engine,
  };
}
