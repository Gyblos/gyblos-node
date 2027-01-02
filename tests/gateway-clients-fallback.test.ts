import assert from 'node:assert/strict';
import { test } from 'node:test';

import { record } from '@gyblos/gateway/contract';

import {
  guestAccount,
  managedGateway,
  paidInput,
  paidReply,
} from './support/gateway-managed';

const messages = '/v1/messages';
const responses = '/v1/responses';

function post(
  f: Awaited<ReturnType<typeof managedGateway>>,
  key: string,
  path: string,
  body: unknown,
) {
  return f.app.request(
    f.env.API_ORIGIN + path,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + key,
      },
      body: JSON.stringify(body),
    },
    f.env,
  );
}

for (const path of [messages, responses]) {
  void test(
    path +
      ' converts approved JSON to one terminal stream without forwarding private fields or resending',
    async (t) => {
      const f = await managedGateway(t);
      await f.fund();
      const input =
        path === messages
          ? paidInput
          : {
              model: paidInput.model,
              input: 'synthetic',
              max_output_tokens: paidInput.max_tokens,
            };
      const response = await post(f, await f.spend(), path, {
        ...input,
        stream: true,
      });
      assert.equal(response.status, 200);
      assert.match(
        response.headers.get('content-type') ?? '',
        /^text\/event-stream/,
      );
      const events = await response.text();
      const terminals =
        path === messages
          ? /event: message_stop/g
          : /event: response.completed/g;
      assert.equal(events.match(terminals)?.length, 1);
      assert.match(events, /response-canary/);
      assert.doesNotMatch(
        events,
        /approvedAtomic|gyblos_payment|gyblos_execution|response.failed/,
      );
      assert.equal(f.calls.length, 1);
      assert.equal((await f.balance()).heldMicros, 0);
      assert.equal((await f.balance()).availableMicros, 4_999_800);
    },
  );
}

for (const stream of [false, true]) {
  void test(
    'failed translation after verified usage leaves the seller available to a second account, stream ' +
      stream,
    async (t) => {
      let first = true;
      const f = await managedGateway(t, async () => {
        const value = paidReply();
        if (!first) return Response.json(value);
        first = false;
        return Response.json({
          ...value,
          choices: [
            {
              index: 0,
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                content: null,
                tool_calls: ['a', 'b'].map((id) => ({
                  id,
                  type: 'function',
                  function: { name: 'lookup', arguments: '{}' },
                })),
              },
            },
          ],
        });
      });
      await f.fund();
      const key = await f.spend();
      const guest = (await f.issue(true, await guestAccount(f))).secret;
      const response = await post(f, key, messages, {
        ...paidInput,
        stream,
        tools: [
          { name: 'lookup', input_schema: { type: 'object', properties: {} } },
        ],
        tool_choice: { type: 'auto', disable_parallel_tool_use: true },
      });
      assert.equal(f.calls.length, 1);
      assert.equal((await f.balance()).heldMicros, 0);
      assert.equal((await f.balance()).availableMicros, 4_999_800);
      assert.equal(
        (await f.entries()).filter((r) => r.kind === 'capture').length,
        1,
      );
      assert.equal(response.ok, false);
      assert.equal(response.headers.get('x-should-retry'), 'false');
      assert.doesNotMatch(
        await response.text(),
        /payment_pending_review|lookup|gyblos_payment|approvedAtomic/,
      );
      const { recent } = await f.summary();
      assert.ok(Array.isArray(recent));
      const row = recent.filter(record)[0];
      assert.equal(row?.status, 'error');
      assert.equal(row?.costMicros, 200);
      assert.equal(row?.input, 10);
      assert.equal(row?.output, 5);
      assert.equal(row?.heldMicros, 0);
      assert.equal((await f.post(guest)).status, 200);
      assert.equal(f.calls.length, 2);
    },
  );
}

for (const path of [messages, responses]) {
  void test(
    path +
      ' preserves a complete approved tool when a streaming client receives buffered JSON',
    async (t) => {
      const f = await managedGateway(t, async () =>
        Response.json({
          ...paidReply(),
          choices: [
            {
              index: 0,
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'call_one',
                    type: 'function',
                    function: { name: 'lookup', arguments: '{}' },
                  },
                ],
              },
            },
          ],
        }),
      );
      await f.fund();
      const schema = { type: 'object', properties: {} };
      const body =
        path === messages
          ? { ...paidInput, tools: [{ name: 'lookup', input_schema: schema }] }
          : {
              model: paidInput.model,
              input: 'synthetic',
              max_output_tokens: 100,
              tools: [{ type: 'function', name: 'lookup', parameters: schema }],
            };
      const reply = await post(f, await f.spend(), path, {
        ...body,
        stream: true,
      });
      assert.equal(reply.status, 200);
      const events = await reply.text();
      assert.match(events, /call_one/);
      assert.match(events, /lookup/);
      assert.match(
        events,
        path === messages ? /"type":"tool_use"/ : /"type":"function_call"/,
      );
      assert.match(
        events,
        path === messages ? /event: message_stop/ : /event: response.completed/,
      );
      assert.doesNotMatch(
        events,
        /gyblos_payment|gyblos_execution|response.failed|event: error/,
      );
      assert.equal((await f.balance()).heldMicros, 0);
      assert.equal(
        (await f.entries()).filter((item) => item.kind === 'capture').length,
        1,
      );
    },
  );

  void test(
    path +
      ' keeps an invalid approval under review even with DONE and claimed usage',
    async (t) => {
      const f = await managedGateway(t, async () => {
        const chunk = {
          ...paidReply(),
          object: 'chat.completion.chunk',
          choices: [
            { index: 0, delta: { content: 'partial' }, finish_reason: null },
          ],
        };
        return new Response(
          'data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        );
      });
      await f.fund();
      const body =
        path === messages
          ? paidInput
          : {
              model: paidInput.model,
              input: 'synthetic',
              max_output_tokens: 100,
            };
      const reply = await post(f, await f.spend(), path, {
        ...body,
        stream: true,
      });
      assert.equal(reply.status, 200);
      const events = await reply.text();
      assert.match(
        events,
        path === messages ? /event: error/ : /event: response.failed/,
      );
      assert.doesNotMatch(
        events,
        /gyblos_payment|message_stop|response.completed/,
      );
      const { recent } = await f.summary();
      assert.ok(Array.isArray(recent));
      assert.equal(recent[0]?.status, 'interrupted');
      assert.equal((await f.balance()).heldMicros, 502000);
      assert.equal(
        (await f.entries()).filter((row) => row.kind === 'capture').length,
        0,
      );
    },
  );
}
