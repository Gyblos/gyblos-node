import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DECLARED_ESTIMATE } from '@gyblos/core/constants';
import { endedToolAnswer } from '@gyblos/core/engine-tools';
import { overbilledKind } from '@gyblos/node/declared-usage';
import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';

const MAX_TOKENS = 8192;
const TEXT =
  'I looked at the project and the loader reads its rows from one data file, so the simplest change is to write that file with the values you described. '.repeat(
    6,
  );
const QUESTION = {
  messages: [{ role: FREE_CHAT_ROLES.USER, content: 'Write the file.' }],
  maxTokens: MAX_TOKENS,
};
const TEXT_TOKENS = 195;
const TEXT_ESTIMATE = Math.ceil(TEXT.length / DECLARED_ESTIMATE.bytesPerToken);
const LETTERS_PER_TOKEN = {
  code: 3.67,
  Chinese: 1.68,
  base64: 1.35,
  hex: 1.14,
  'an SVG path': 1.04,
  'a CSV of numbers': 1.04,
};

const cut = (
  { text = TEXT, reasoning = '' }: { text?: string; reasoning?: string },
  lettersPerToken: number,
) =>
  endedToolAnswer({
    finish: ENGINE_DONE_REASONS.LENGTH,
    text,
    reasoning,
    calls: [
      {
        id: 'c1',
        name: 'write',
        arguments: 'x'.repeat((MAX_TOKENS - TEXT_TOKENS) * lettersPerToken),
      },
    ],
    tools: [{ name: 'write', parameters: '{"type":"object"}' }],
    usage: { inputTokens: 40, outputTokens: MAX_TOKENS },
    maxTokens: MAX_TOKENS,
  });

for (const [content, lettersPerToken] of Object.entries(LETTERS_PER_TOKEN))
  void test(`text before a cut call with ${content} is charged at most its own estimate`, () => {
    for (const delivered of [
      { text: TEXT, reasoning: '' },
      { text: '', reasoning: TEXT },
      { text: TEXT.slice(0, 300), reasoning: TEXT.slice(300) },
    ]) {
      const { usage, finishReason } = cut(delivered, lettersPerToken);
      assert.equal(finishReason, ENGINE_DONE_REASONS.LENGTH);
      assert.ok(usage.outputTokens >= 1);
      assert.ok(
        usage.outputTokens <= TEXT_ESTIMATE,
        `${usage.outputTokens} tokens for a text of about ${TEXT_TOKENS}`,
      );
      assert.equal(overbilledKind(QUESTION, usage, delivered), undefined);
    }
  });

void test('a few words before a cut call are not charged as part of the call', () => {
  assert.equal(cut({ text: 'Done.' }, 0.01).usage.outputTokens, 2);
  assert.equal(cut({ text: '' }, 1).usage.outputTokens, 1);
});
