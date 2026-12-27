import type {
  InferenceBuildInput,
  InferenceResult,
  InferenceUsage,
} from '@gyblos/protocol/inference';
import { countedTools } from '@gyblos/protocol/request-options';

import { DECLARED_LEARNING } from './constants';

export type Delivered = Pick<
  InferenceResult,
  'text' | 'toolCalls' | 'reasoning'
>;
type Conversation = Pick<InferenceBuildInput, 'messages' | 'tools' | 'options'>;

const LETTER_OR_DIGIT = /[a-z0-9]/iu;
const BLANK = /\s/u;

function repeats(character: string, previous: string) {
  if (
    (character.codePointAt(0) ?? 0) > DECLARED_LEARNING.lastAsciiCode ||
    LETTER_OR_DIGIT.test(character)
  )
    return false;
  return (
    character === previous || (BLANK.test(character) && BLANK.test(previous))
  );
}

function textUnits(text: string) {
  let units = 0;
  let previous = '';
  for (const character of text) {
    if (!repeats(character, previous))
      units +=
        (character.codePointAt(0) ?? 0) >= DECLARED_LEARNING.firstWideCode
          ? 2
          : 1;
    previous = character;
  }
  return units;
}

const inputUnits = (input: Conversation) =>
  textUnits(
    [
      ...input.messages.map((message) => {
        const calls = 'toolCalls' in message ? message.toolCalls : [];
        return (
          message.content +
          calls.map((call) => call.name + call.arguments).join('')
        );
      }),
      ...(countedTools(input) ?? []).map(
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

interface Ratio {
  units: number;
  tokens: number;
}

function median(values: readonly number[]) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = sorted.length >> 1;
  const upper = sorted[middle] ?? 0;
  return sorted.length % 2 ? upper : (upper + (sorted[middle - 1] ?? 0)) / 2;
}

function learnedRatio() {
  const buyers = new Map<string, Ratio>();
  return {
    learn(buyer: string, sampleUnits: number, sampleTokens: number) {
      if (
        sampleUnits < DECLARED_LEARNING.minSampleUnits ||
        !Number.isSafeInteger(sampleTokens) ||
        sampleTokens < 1
      )
        return;
      const ratio = buyers.get(buyer) ?? { units: 0, tokens: 0 };
      buyers.delete(buyer);
      buyers.set(buyer, ratio);
      const oldest = buyers.keys().next().value;
      if (buyers.size > DECLARED_LEARNING.maxBuyers && oldest !== undefined)
        buyers.delete(oldest);
      if (ratio.units >= DECLARED_LEARNING.memoryUnits) {
        ratio.units /= 2;
        ratio.tokens /= 2;
      }
      ratio.units += sampleUnits;
      ratio.tokens += Math.min(
        Math.max(
          sampleTokens,
          sampleUnits / DECLARED_LEARNING.maxUnitsPerToken,
        ),
        sampleUnits / DECLARED_LEARNING.minUnitsPerToken,
      );
    },
    tokens: (value: number) =>
      buyers.size
        ? Math.round(
            value *
              median(
                [...buyers.values()].map(({ units, tokens }) => tokens / units),
              ),
          )
        : Math.floor(value / DECLARED_LEARNING.unitsPerToken),
  };
}

export function createDeclaredEstimate() {
  const input = learnedRatio();
  const output = learnedRatio();
  return {
    learn(
      buyer: string,
      request: Conversation,
      result: Delivered,
      usage: Pick<
        InferenceUsage,
        'inputTokens' | 'outputTokens' | 'reasoningTokens'
      >,
    ) {
      input.learn(buyer, inputUnits(request), usage.inputTokens);
      output.learn(
        buyer,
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
