import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createModelTokenizer } from '@gyblos/engine-ollama';
import { pinnedTokenizer } from '@gyblos/protocol/models';

import { REAL_MODELS } from '../support/coding-agents/real/constants';
import { moneyLedger } from '../support/coding-agents/real/ledger';
import { realProvider } from '../support/coding-agents/real/provider';
import { deepseekV41 } from '../support/deepseek-v41';
import { DONE, finish, sse } from '../support/fake-openai';

void test('every real model with a pinned tokenizer brings it to the run', async () => {
  for (const { id, tokenizer } of REAL_MODELS)
    assert.equal((await tokenizer?.())?.pin, pinnedTokenizer(id), id);
});

void test('a call to a recounted model is paid by its own tokenizer, not by the reported usage', async (t) => {
  const results = await mkdtemp(join(tmpdir(), 'gyblos-real-recount-'));
  t.after(() => rm(results, { recursive: true, force: true }));
  const { pin, artifacts } = await deepseekV41();
  const meter = createModelTokenizer(artifacts, pin);
  const tool = { name: 'shell', parameters: '{"type":"object"}' };
  const parts = [
    { id: 'c1', function: { name: 'shell', arguments: '{"cmd":' } },
    { function: { arguments: '"ls"}' } },
  ];
  const answer = (finished: string) =>
    new Response(
      parts
        .map((part) =>
          sse({
            choices: [
              { index: 0, delta: { tool_calls: [{ index: 0, ...part }] } },
            ],
          }),
        )
        .join('') +
        finish(finished) +
        sse({
          choices: [],
          usage: { prompt_tokens: 9, completion_tokens: 900 },
        }) +
        DONE,
    );
  const paid = async (finished: string) => {
    const provider = await realProvider({
      model: REAL_MODELS[0],
      key: 'synthetic',
      ledger: moneyLedger(join(results, 'money.json'), 1),
      meter,
      request: () => Promise.resolve(answer(finished)),
    });
    try {
      const reply = await fetch(`${provider.base}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${provider.token}` },
        body: JSON.stringify({
          messages: [{ role: 'user', content: 'Task-1: hi' }],
          tools: [
            {
              type: 'function',
              function: { name: tool.name, parameters: { type: 'object' } },
            },
          ],
          max_tokens: 4096,
        }),
      });
      await reply.text();
      return provider.calls[0]?.paid;
    } finally {
      await provider.close();
    }
  };
  const input = meter.chat([{ role: 'user', content: 'Task-1: hi' }], [tool]);
  const output = meter.output!('', [
    { id: 'c1', name: 'shell', arguments: '{"cmd":"ls"}' },
  ]);
  assert.deepEqual(await paid('tool_calls'), {
    least: [input, output],
    most: [input, output],
  });
  assert.deepEqual(await paid('length'), {
    least: [input, 0],
    most: [input, 900],
  });
});
