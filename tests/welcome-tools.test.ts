import assert from 'node:assert/strict';
import test from 'node:test';

import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import { DECLARED_METER } from '@gyblos/node/free-meter';

import { BUDGET, remaining } from './support/free-credits-usage-helpers';
import { welcomeFixture } from './support/welcome-spending';

for (const valid of [true, false]) {
  void test(
    'partial tool output is metered without exposing a truncated call, valid count ' +
      valid,
    async () => {
      const { serve, request, peer, live, credit, diagnostics } =
        await welcomeFixture();
      live.meter = DECLARED_METER;
      const events = [
        { choices: [{ delta: { content: 'answer' } }] },
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'a',
                    function: {
                      name: 'get_time',
                      arguments: '{"zone":"' + 'x'.repeat(40),
                    },
                  },
                ],
              },
              finish_reason: 'length',
            },
          ],
        },
        {
          choices: [],
          usage: { prompt_tokens: 5, completion_tokens: valid ? 10 : 1 },
        },
      ];
      live.engine = createOpenAiEngine(
        {
          base: 'http://127.0.0.1:9999/v1',
          model: live.model.name,
          contextTokens: live.model.contextTokens,
          recountable: false,
        },
        async () =>
          new Response(
            events
              .map((event) => 'data: ' + JSON.stringify(event) + '\n\n')
              .join('') + 'data: [DONE]\n\n',
            { headers: { 'content-type': 'text/event-stream' } },
          ),
      );
      const visible: string[] = [];
      const response = await serve().stream(
        {
          ...request,
          input: {
            ...request.input,
            tools: [
              {
                name: 'get_time',
                parameters:
                  '{"type":"object","properties":{"zone":{"type":"string"}}}',
              },
            ],
          },
        },
        peer,
        new AbortController().signal,
        async (text) => {
          visible.push(text);
        },
      );
      assert.deepEqual(visible, ['answer']);
      assert.ok(response.error);
      assert.equal(response.result, undefined);
      assert.equal(remaining(credit), BUDGET - (valid ? 26 : 1000));
      assert.equal(
        credit.dump('credit_reservations')[0]?.state,
        valid ? 'reported' : 'reserved',
      );
      assert.doesNotMatch(JSON.stringify(diagnostics), /get_time|xxxx|answer/u);
    },
  );
}
