import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FREE_METERING, OVERBILLED_KINDS } from '@gyblos/node/constants';
import { createDeclaredEstimate } from '@gyblos/node/declared-estimate';
import {
  overbilledKind,
  verifyDeclaredUsage,
} from '@gyblos/node/declared-usage';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import { runningUsage, stoppedResult } from '@gyblos/node/stopped-generation';
import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';

import answers from './fixtures/dense-answers.json' with { type: 'json' };

const input = {
  messages: [{ role: FREE_CHAT_ROLES.USER, content: 'write it' }],
  maxTokens: 32_768,
};
const bytes = (text: string) => new TextEncoder().encode(text).length;
const PLAIN_KINDS = ['prose en', 'docs es', 'ts code'];
const REPEATS = 8;

const shapes = (content: string) => {
  const written = JSON.stringify({ path: 'out/file', content });
  return {
    'an answer': { text: content },
    reasoning: { text: '', reasoning: content },
    'a tool call': {
      text: '',
      toolCalls: [{ id: 'c1', name: 'write', arguments: written }],
    },
  };
};

for (const { kind, text, tokens } of answers) {
  const counts = Object.values(tokens);
  void test(`an honest seller is never marked for writing ${kind}, with six tokenizers`, () => {
    const long = text.repeat(REPEATS);
    for (const [shape, delivered] of Object.entries(shapes(long)))
      for (const [tokenizer, count] of Object.entries(tokens))
        assert.equal(
          overbilledKind(
            input,
            { inputTokens: 10, outputTokens: count * REPEATS },
            delivered,
          ),
          undefined,
          `${shape}: ${tokenizer} counts ${count * REPEATS} tokens`,
        );
  });

  void test(`a count past every byte of ${kind} is refused, never paid`, () => {
    assert.throws(() =>
      verifyDeclaredUsage(input, {
        text,
        finishReason: ENGINE_DONE_REASONS.STOP,
        usage: {
          inputTokens: 10,
          outputTokens: bytes(text) + FREE_METERING.declaredTemplateTokens + 1,
        },
      }),
    );
  });

  if (PLAIN_KINDS.includes(kind))
    void test(`a seller that declares two and a half times the tokens of ${kind} is still marked`, () => {
      const outputTokens = Math.ceil(Math.max(...counts) * REPEATS * 2.5);
      assert.equal(
        overbilledKind(
          input,
          { inputTokens: 10, outputTokens },
          { text: text.repeat(REPEATS) },
        ),
        OVERBILLED_KINDS.INFLATED,
      );
    });
}

void test('a model stuck in a loop never costs an honest seller a mark', () => {
  const text = 'maybe'.repeat(600);
  for (const delivered of Object.values(shapes(text)))
    assert.equal(
      overbilledKind(input, { inputTokens: 10, outputTokens: 1799 }, delivered),
      undefined,
    );
});

for (const learned of answers)
  void test(`stopping an answer never marks a seller that learned its estimate from ${learned.kind}`, () => {
    const estimate = createDeclaredEstimate();
    estimate.learn(
      'buyer',
      input,
      { text: learned.text },
      {
        inputTokens: 10,
        outputTokens: Math.max(...Object.values(learned.tokens)),
      },
    );
    for (const { kind, text } of answers)
      for (const written of [600, 1500, 3000, 6000]) {
        const part = text.repeat(REPEATS).slice(0, written);
        for (const delivered of [
          { text: part },
          { text: '', reasoning: part },
        ]) {
          const result = stoppedResult(
            { meter: DECLARED_METER, estimate },
            input,
            10,
            delivered,
            runningUsage(() => delivered),
          );
          verifyDeclaredUsage(input, result);
          assert.equal(
            overbilledKind(input, result.usage, result),
            undefined,
            `${result.usage.outputTokens} for ${written} characters of ${kind}`,
          );
        }
      }
  });

void test('each tool call has its own allowance', () => {
  const toolCalls = Array.from({ length: 4 }, (_, index) => ({
    id: `c${index}`,
    name: 'go',
    arguments: '{}',
  }));
  const inflated = (outputTokens: number) =>
    overbilledKind(
      input,
      { inputTokens: 10, outputTokens },
      { text: '', toolCalls },
    );
  const { declaredTemplateTokens } = FREE_METERING;
  assert.equal(inflated(5 * declaredTemplateTokens), undefined);
  assert.equal(inflated(6 * declaredTemplateTokens), OVERBILLED_KINDS.INFLATED);
});
