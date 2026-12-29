import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { BUYER_KEY_CHARGE } from '@gyblos/protocol/buyer-api-keys';

import { OPERATOR_TOKEN, operatorFetch } from './support/buyer-http-auth';
import {
  CALLS,
  events,
  host,
  MODEL,
  SELECTION,
  SHELL,
} from './support/buyer-responses';

const messages = [{ role: 'user', content: 'List files' }];
const requests = {
  '/v1/chat/completions': {
    messages,
    tools: [
      {
        type: 'function',
        function: { name: SHELL.name, parameters: SHELL.parameters },
      },
    ],
  },
  '/v1/responses': { input: 'List files', tools: [SHELL] },
  '/v1/messages': {
    messages,
    max_tokens: 20,
    tools: [{ name: SHELL.name, input_schema: SHELL.parameters }],
  },
};

function post(url: string, path: string, body: object, stream: boolean) {
  return operatorFetch(new URL(path, url), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...body, model: MODEL, stream }),
  });
}

function terminal(path: string, text: string) {
  if (path === '/v1/chat/completions') {
    assert.match(text, /data: \[DONE\]\n\n$/u);
    const stream = events(text.slice(0, text.indexOf('data: [DONE]')));
    assert.equal(stream.length, 2);
    assert.equal(stream[0].choices[0].delta.tool_calls[0].id, 'call_a');
    assert.equal(stream[0].choices[0].finish_reason, null);
    assert.equal(stream[1].choices[0].finish_reason, 'tool_calls');
    return stream[1].usage;
  }
  const stream = events(text);
  if (path === '/v1/responses') {
    assert.deepEqual(
      stream.map((event) => event.type),
      [
        'response.created',
        'response.output_item.added',
        'response.function_call_arguments.done',
        'response.output_item.done',
        'response.completed',
      ],
    );
    assert.equal(stream[3].item.call_id, 'call_a');
    return stream.at(-1).response.usage;
  }
  assert.deepEqual(
    stream.map((event) => event.type),
    [
      'message_start',
      'content_block_start',
      'content_block_stop',
      'content_block_start',
      'content_block_delta',
      'content_block_stop',
      'message_delta',
      'message_stop',
    ],
  );
  assert.equal(stream[3].content_block.id, 'call_a');
  assert.equal(stream.at(-2).delta.stop_reason, 'tool_use');
  return stream.at(-2).usage;
}

function expected(path: string, cached: number | undefined) {
  if (path === '/v1/chat/completions')
    return {
      prompt_tokens: 9,
      completion_tokens: 4,
      total_tokens: 13,
      ...(cached !== undefined && {
        prompt_tokens_details: { cached_tokens: cached },
      }),
    };
  if (path === '/v1/responses')
    return {
      input_tokens: 9,
      output_tokens: 4,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 13,
      ...(cached !== undefined && {
        input_tokens_details: { cached_tokens: cached },
      }),
    };
  return {
    input_tokens: 9 - (cached ?? 0),
    output_tokens: 4,
    ...(cached !== undefined && { cache_read_input_tokens: cached }),
  };
}

for (const [path, body] of Object.entries(requests)) {
  for (const cached of [undefined, 0, 6]) {
    void test(`${path} preserves tool usage and event order with cache reads ${cached ?? 'unknown'}`, async (t) => {
      const usage = {
        ...CALLS.usage,
        ...(cached !== undefined && { cachedInputTokens: cached }),
      };
      const server = await host(
        { ...CALLS, toolCalls: CALLS.toolCalls!.slice(0, 1), usage },
        [],
      );
      t.after(() => server.close());
      for (const stream of [false, true]) {
        const response = await post(server.url, path, body, stream);
        assert.equal(response.status, 200);
        const actual = stream
          ? terminal(path, await response.text())
          : (await response.json()).usage;
        assert.deepEqual(actual, expected(path, cached));
      }
    });
  }
  void test(
    `${path} aborts the only dispatched execution on stream disconnect`,
    { timeout: 5000 },
    async (t) => {
      let stop = () => {};
      const stopped = new Promise<void>((resolve) => {
        stop = resolve;
      });
      let attempts = 0;
      const server = await startFreeBuyerHttp(
        async () => assert.fail('expected streaming'),
        { selection: SELECTION, maxTokens: 100, tools: true },
        {
          port: 0,
          token: OPERATOR_TOKEN,
          stream: async (_input, signal, delta) => {
            attempts++;
            await delta('first');
            if (!signal.aborted) await once(signal, 'abort');
            stop();
            return CALLS;
          },
        },
      );
      t.after(() => server.close());
      const response = await post(server.url, path, body, true);
      assert.equal(response.status, 200);
      const reader = response.body!.getReader();
      assert.equal((await reader.read()).done, false);
      await reader.cancel();
      await stopped;
      assert.equal(attempts, 1);
    },
  );
}

void test('the v1 key ledger survives an update with both an approved amount and a pending hold', async (t) => {
  const scope = {
    network: 'synthetic-network',
    mint: '1'.repeat(32),
    payer: '2'.repeat(32),
  };
  const quote = (maxAtomic: string) => ({
    maxAtomic,
    requestId: 'synthetic-request',
    requestDigest: 'a'.repeat(64),
    sellerNodeId: 'b'.repeat(64),
  });
  let stored: string | undefined;
  const files = {
    read: async () => stored,
    write: async (value: string) => {
      stored = value;
    },
  };
  const first = await createBuyerApiKeys({ files, scope });
  t.after(() => first.close());
  const { id, secret } = await first.create('Synthetic', '100');
  assert.ok(/^gyb_[A-Za-z0-9_-]{43}$/u.test(secret));
  const used = first.operation(id);
  await used.reserve(quote('50'));
  await used.complete('20', BUYER_KEY_CHARGE.APPROVED);
  const pending = first.operation(id);
  await pending.reserve(quote('70'));
  await first.close();
  const saved = JSON.parse(stored!);
  const held = saved.pending[0].id;
  assert.deepEqual(saved, {
    version: 1,
    scope,
    keys: [
      {
        id,
        name: 'Synthetic',
        limitAtomic: '100',
        settledAtomic: '0',
        approvedAtomic: '20',
        spentAtomic: '20',
        reservedAtomic: '70',
        revoked: false,
        hint: secret.slice(-4),
        digest: createHash('sha256').update(secret).digest('hex'),
      },
    ],
    pending: [{ ...quote('70'), id: held, keyId: id }],
  });
  const after = await createBuyerApiKeys({ files, scope });
  t.after(() => after.close());
  assert.equal(after.authenticate(secret), id);
  assert.equal(after.operation(id).ceiling('100'), '10');
  assert.equal((await after.snapshot()).blocked, true);
});
