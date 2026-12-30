import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { secretMasks } from '@gyblos/buyer/secret-mask';
import { record } from '@gyblos/gateway/contract';
import { managedBuyer, receiver } from '@gyblos/gateway/host';

import { batchDeferred } from './support/batch-deferred';
import { OPERATOR_TOKEN, operatorFetch } from './support/buyer-http-auth';
import { sampleChat } from './support/gateway';
import { ask, options, seller } from './support/gateway-managed-buyer';
import { openGateway } from './support/gateway-open';
import { answer, SELECTION } from './support/personal-fixtures';
import { only, sentBy, user } from './support/secret-fixtures';

const header = 'gyblos-mask-scope';
const scope = () => randomBytes(32).toString('hex');
const secret = 'Winter#Tree42';

void test('shared mask history is bounded and an absent or invalid bridge scope is single-use', () => {
  const masks = secretMasks(undefined);
  const issue = (id: string | string[] | null) =>
    only(sentBy(masks(undefined, id), [user('password=' + secret)]));
  for (const value of [null, '', 'malformed', [scope(), scope()]])
    assert.notEqual(issue(value), issue(value));
  const first = scope();
  const second = scope();
  const keep = issue(first);
  const evict = issue(second);
  for (let i = 0; i < 126; i++) issue(scope());
  assert.equal(issue(first), keep);
  issue(scope());
  assert.notEqual(issue(second), evict);
  assert.equal(issue(first), keep);
  assert.notEqual(
    only(sentBy(masks('other', first), [user('password=' + secret)])),
    keep,
  );
});

void test('two Gateway accounts on one host keep mask history and names separate', async (t) => {
  const seen: string[] = [];
  const server = await startFreeBuyerHttp(
    async (input) => {
      const text = input.messages[0]?.content ?? '';
      seen.push(text);
      return answer(
        text.includes('password=') ? 'Use ' + only(text) + ' .' : 'ok',
      );
    },
    { selection: SELECTION, maxTokens: 20 },
    { port: 0, token: OPERATOR_TOKEN },
  );
  t.after(() => server.close());
  const send = async (id: string, content: string) => {
    const reply = await operatorFetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [header]: id },
      body: JSON.stringify({
        model: SELECTION.modelId,
        messages: [user(content)],
      }),
    });
    assert.equal(reply.status, 200);
    return reply.text();
  };
  const alice = scope();
  const bob = scope();
  const value = 'password=' + secret;
  const echoed = 'Use ' + secret + ' .';
  assert.ok((await send(alice, value)).includes(echoed));
  await send(alice, echoed);
  await send(bob, echoed);
  assert.ok(!seen[1]?.includes(secret));
  assert.equal(seen[2], echoed);
  await send(bob, value);
  assert.equal(only(seen[0] ?? ''), only(seen[1] ?? ''));
  assert.notEqual(only(seen[0] ?? ''), only(seen[3] ?? ''));
  assert.ok(seen.every((text) => !text.includes(alice) && !text.includes(bob)));
});

void test('Gateway derives distinct private buyer scopes for keys and Playground, never from the chat', async (t) => {
  const scopes: unknown[] = [];
  const f = await openGateway(t, async (...args) => {
    assert.equal(args[1], 'chat');
    assert.deepEqual(args[2], { ...sampleChat, max_tokens: 512 });
    scopes.push(args.at(4));
    return Response.json({
      choices: [],
      usage: { prompt_tokens: 3, completion_tokens: 1 },
    });
  });
  const a = await f.join(641);
  const b = await f.join(642);
  const other = await f.join(641);
  for (const member of [a, b, other, a]) {
    assert.equal((await member.chat()).status, 200);
    assert.equal((await member.consoleCall('chat', sampleChat)).status, 200);
  }
  assert.ok(
    scopes.every((id) => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)),
  );
  assert.equal(scopes.length, 8);
  assert.equal(new Set(scopes).size, 5);
  assert.equal(scopes[0], scopes[6]);
  assert.equal(scopes[1], scopes[5]);
  assert.equal(scopes[1], scopes[7]);
});

void test('a native bridge carries mask scope only to the delegated loopback POST', async () => {
  const id = scope();
  const requests: Request[] = [];
  const body = ask();
  const connector = managedBuyer(options(), async (request) => {
    requests.push(request);
    const headers = {
      'x-request-id': body.requestId,
      'gyblos-managed-seller': seller,
      etag: '"' + crypto.randomUUID() + '"',
    };
    if (request.method === 'GET')
      return new Response(null, { status: 204, headers });
    return Response.json({}, { headers });
  });
  const sent = batchDeferred<void>();
  const link = receiver(
    {
      readyState: 1,
      bufferedAmount: 0,
      terminate: () => assert.fail(),
      send: (raw) => {
        const result: unknown = JSON.parse(raw);
        if (record(result) && result.type === 'end') sent.resolve();
      },
    },
    connector.run,
    { account: 'managed-' + seller },
  );
  try {
    const frame = {
      id: crypto.randomUUID(),
      type: 'request',
      command: 'chat',
      body,
    };
    link.receive(JSON.stringify({ ...frame, maskScope: 'malformed' }));
    assert.equal(requests.length, 0);
    link.receive(JSON.stringify({ ...frame, maskScope: id }));
    assert.equal(requests.length, 1);
    await sent.promise;
    assert.equal(requests.length, 2);
    assert.equal(requests[0]?.headers.get(header), null);
    const last = requests[1];
    assert.ok(last);
    assert.equal(last.headers.get(header), id);
    assert.ok(!(await last.text()).includes(id));
  } finally {
    link.cancel();
  }
});
