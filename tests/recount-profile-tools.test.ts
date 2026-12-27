import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { createModelTokenizer } from '@gyblos/engine-ollama';
import { TOKENIZER_PROFILES } from '@gyblos/protocol/constants';
import { tokenizerProfileSpec } from '@gyblos/protocol/models';

import { WORD_COUNTER } from './support/cli-e2e-tokenizer';

const sha256 = (body: string) =>
  createHash('sha256').update(body).digest('hex');
const words = (count: number) => Array(count).fill('word').join(' ');

for (const profile of Object.values(TOKENIZER_PROFILES))
  void test(`the ${profile} profile counts tool definitions, calls and results`, () => {
    const chatTemplate = 'synthetic';
    const meter = createModelTokenizer(
      { ...WORD_COUNTER, chatTemplate },
      {
        repository: 'synthetic/model',
        revision: '0'.repeat(40),
        sha256: sha256(WORD_COUNTER.tokenizer),
        configSha256: sha256(WORD_COUNTER.config),
        chatTemplateSha256: tokenizerProfileSpec(profile).artifacts.chatTemplate
          ? sha256(chatTemplate)
          : null,
        meteringProfile: profile,
        artifactDirectory: null,
      },
    );
    const calls = (note: number) => [
      {
        id: 'a',
        name: 'lookup',
        arguments: JSON.stringify({ note: words(note) }),
      },
    ];
    const input = ({ definition = 1, call = 1, result = 1 }) =>
      meter.chat(
        [
          { role: 'user', content: 'Hi' },
          { role: 'assistant', content: '', toolCalls: calls(call) },
          { role: 'tool', toolCallId: 'a', content: words(result) },
        ],
        [
          {
            name: 'lookup',
            description: words(definition),
            parameters: '{"type":"object"}',
          },
        ],
      );
    for (const part of ['definition', 'call', 'result'])
      assert.equal(input({ [part]: 6 }) - input({}), 5, part);
    assert.equal(meter.output!('', calls(6)) - meter.output!('', calls(1)), 5);
  });
