import assert from 'node:assert/strict';
import { request, type IncomingMessage } from 'node:http';

import type { Response as EdgeResponse, Miniflare } from 'miniflare';

import { record } from '@gyblos/gateway/contract';
import { receiver } from '@gyblos/gateway/host';
import { usage, type Counts } from '@gyblos/gateway/usage';

import { batchDeferred } from '../support/batch-deferred';
import {
  api,
  consoleOrigin,
  type startWorker,
} from './gateway-workerd-runtime';

type Runtime = Awaited<ReturnType<typeof startWorker>>;
type Format = 'responses' | 'messages';

export function agentCounts(format: Format, reply: Record<string, unknown>) {
  assert.ok(record(reply.usage));
  const { input_tokens: input, output_tokens: output } = reply.usage;
  assert.ok(typeof input === 'number' && typeof output === 'number');
  if (format === 'responses') {
    assert.equal(reply.object, 'response');
    assert.ok(Array.isArray(reply.output) && reply.output.length);
    const details = reply.usage.input_tokens_details;
    assert.ok(record(details) && typeof details.cached_tokens === 'number');
    return { input, output, cachedInputTokens: details.cached_tokens };
  }
  assert.equal(reply.type, 'message');
  assert.ok(Array.isArray(reply.content) && reply.content.length);
  const cached = reply.usage.cache_read_input_tokens;
  assert.ok(typeof cached === 'number');
  return { input: input + cached, output, cachedInputTokens: cached };
}

export async function meterRequest(
  owner: Awaited<ReturnType<typeof account>>,
  target: string,
  content: string,
  progress: () => Readonly<Record<string, number>>,
  format?: Format,
) {
  const reply = format
    ? await owner.agent(format, target, content)
    : await owner.ask({
        model: target,
        messages: [{ role: 'user', content }],
        max_tokens: 8,
      });
  assert.equal(
    reply.status,
    200,
    'Gateway HTTP ' + reply.status + ' ' + JSON.stringify(progress()),
  );
  const id = reply.headers.get('x-request-id');
  assert.ok(id);
  const body = await object(reply);
  if (format) return { id, counts: agentCounts(format, body) };
  assert.ok(
    Array.isArray(body.choices) && body.choices[0]?.message?.content?.trim(),
  );
  const counts = usage(body);
  assert.ok(counts);
  return { id, counts };
}

export async function object(response: EdgeResponse, status = 200) {
  assert.equal(response.status, status);
  const body: unknown = await response.json();
  assert.ok(record(body));
  return body;
}

export function consoleRequest(
  edge: Miniflare,
  path: string,
  cookie = '',
  workspace = '',
  body?: unknown,
) {
  return edge.dispatchFetch(consoleOrigin + '/api/console/' + path, {
    headers: {
      origin: consoleOrigin,
      cookie,
      'x-gyblos-console': '1',
      'x-gyblos-workspace': workspace,
      'content-type': 'application/json',
    },
    ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }),
  });
}

export async function githubSession(
  edge: Miniflare,
  github: Runtime['github'],
  id: number,
) {
  const start = await consoleRequest(edge, 'github', '', '', {});
  const url = new URL(String((await object(start)).url));
  assert.equal(url.hostname, 'github.com');
  const state = url.searchParams.get('state');
  assert.ok(state);
  const proof = start.headers
    .getSetCookie()
    .map((row) => row.split(';')[0])
    .join('; ');
  const params = new URLSearchParams({
    state,
    iss: 'https://github.com/login/oauth',
    code: github.code(id),
  });
  const end = await edge.dispatchFetch(
    consoleOrigin + '/api/auth/github/callback?' + params,
    { headers: { cookie: proof }, redirect: 'manual' },
  );
  assert.equal(end.status, 302);
  const session = end.headers
    .getSetCookie()
    .find((line) => line.includes('session_token='))
    ?.split(';')[0];
  assert.equal(
    new URL(end.headers.get('location') ?? '', consoleOrigin).href,
    consoleOrigin + (session ? '/' : '/?github=failed'),
  );
  return session;
}

export async function account(
  edge: Miniflare,
  github: Runtime['github'],
  id: number,
  managed = false,
  workspace = managed ? String(id) : 'public-' + id,
) {
  const session = await githubSession(edge, github, id);
  assert.ok(session);
  const data = await object(await consoleRequest(edge, 'summary', session));
  assert.equal(data.shared, managed ? undefined : true);
  if (managed) assert.equal(data.buyer, false);
  assert.equal(data.creditsEnabled, managed);
  assert.equal(data.workspace, workspace);
  return keyedAccount(edge, session, workspace, managed);
}

export async function keyedAccount(
  edge: Miniflare,
  session: string,
  workspace: string,
  managed: boolean,
  limit = 10,
) {
  const call = (path: string, body?: unknown) =>
    consoleRequest(edge, path, session, workspace, body);
  const key = await object(
    await call('keys', {
      name: 'fixture',
      limit,
      external: managed,
      ...(managed && { managed }),
    }),
    201,
  );
  const { secret, id: keyId } = key;
  assert.ok(typeof secret === 'string' && typeof keyId === 'string');
  const headers = {
    authorization: 'Bearer ' + secret,
    'content-type': 'application/json',
  };
  const models = () => edge.dispatchFetch(api + 'models', { headers });
  const ask = (input: unknown, operation?: string) =>
    edge.dispatchFetch(api + 'chat/completions', {
      headers: operation
        ? { ...headers, 'Idempotency-Key': operation }
        : headers,
      method: 'POST',
      body: JSON.stringify(input),
    });
  const agent = (format: Format, model: string, input: string) => {
    const messages = format === 'messages';
    const body = messages
      ? { model, messages: [{ role: 'user', content: input }], max_tokens: 8 }
      : { model, input, store: false, max_output_tokens: 8 };
    return edge.dispatchFetch(api + format, {
      method: 'POST',
      headers: messages
        ? { 'content-type': 'application/json', 'x-api-key': secret }
        : headers,
      body: JSON.stringify(body),
    });
  };
  return { call, models, ask, agent, secret, keyId };
}

export async function connect(
  edge: Miniflare,
  slot: Pick<Runtime['slot'], 'id' | 'secret'> & { nativeCapacity?: number },
  run: Parameters<typeof receiver>[1],
) {
  const response = await edge.dispatchFetch(consoleOrigin + '/internal/host', {
    headers: {
      upgrade: 'websocket',
      'x-gyblos-account': slot.id,
      'x-gyblos-mask-scopes': '1',
      ...(slot.nativeCapacity !== undefined &&
        slot.nativeCapacity !== 1 && {
          'x-gyblos-capacity': 'native:' + slot.nativeCapacity,
        }),
      authorization: 'Bearer ' + slot.secret,
    },
  });
  assert.equal(response.status, 101);
  const socket = response.webSocket;
  assert.ok(socket);

  const pipe = receiver(
    {
      readyState: 1,
      bufferedAmount: 0,
      send: (text) => socket.send(text),
      terminate: () => socket.close(),
    },
    run,
    { account: slot.id, nativeCapacity: slot.nativeCapacity },
  );
  socket.addEventListener('message', ({ data }) => {
    assert.ok(typeof data === 'string');
    pipe.receive(data);
  });
  socket.accept();
  return {
    close() {
      pipe.cancel();
      socket.close();
    },
  };
}

export function openChat(
  socket: URL,
  user: Pick<PoolKey, 'secret'>,
  disposables: AsyncDisposableStack,
  chat: object,
) {
  assert.equal(socket.hostname, '127.0.0.1');
  const incoming = batchDeferred<IncomingMessage | undefined>();
  const client = request(
    socket,
    {
      path: api + 'chat/completions',
      agent: false,
      signal: AbortSignal.timeout(30_000),
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + user.secret,
        'content-type': 'application/json',
      },
    },
    incoming.resolve,
  );
  disposables.defer(() => {
    client.destroy();
  });
  client.on('error', () => incoming.resolve(undefined));
  client.end(JSON.stringify({ ...chat, stream: true }));
  return { client, response: incoming.promise };
}

export async function beginText(
  socket: URL,
  owner: Pick<PoolKey, 'secret'>,
  resources: AsyncDisposableStack,
  chat: object,
) {
  const { response } = openChat(socket, owner, resources, chat);
  const res = await response;
  assert.ok(res);
  assert.equal(res.statusCode, 200);
  const id = res.headers['x-request-id'];
  assert.ok(typeof id === 'string');
  res.setEncoding('utf8');
  const reader = res.iterator({ destroyOnReturn: false });
  let text = '';
  while (!/"content":"[^"]/.test(text)) {
    const chunk = await reader.next();
    assert.equal(chunk.done, false, 'no first token');
    text += String(chunk.value);
  }
  return {
    id,
    cancel: () => {
      res.destroy();
    },
    finish: async () => {
      for await (const chunk of reader) text += String(chunk);
      assert.equal(
        text.match(/^data: \[DONE\]$/gm)?.length,
        1,
        JSON.stringify({
          frames: text.match(/^data:/gm)?.length,
          error: text.includes('"error"'),
          usage: text.includes('"usage"'),
          end: text.includes('[DONE]'),
        }),
      );
      let tokens: Counts | null = null;
      for (const line of text.split('\n')) {
        if (!line.startsWith('data: {')) continue;
        const event: unknown = JSON.parse(line.slice(6));
        assert.ok(record(event));
        tokens = usage(event) ?? tokens;
      }
      assert.ok(tokens);
      return tokens;
    },
  };
}

type PoolKey = Awaited<ReturnType<typeof account>>;

export function trackTrialKey(resources: AsyncDisposableStack, owner: PoolKey) {
  return resources.adopt(owner, async (user) => {
    await object(await user.call('keys/revoke', { id: user.keyId }));
    const denied = await user.models();
    await denied.body?.cancel();
    assert.equal(denied.status, 401);
  });
}
export type PoolRow = [
  id: string,
  key: PoolKey,
  status: 'ok' | 'cancelled' | 'error',
  counts?: Counts,
];
export async function verifyPoolUsage(
  a: PoolKey,
  b: PoolKey,
  requests: PoolRow[],
) {
  const summary = await object(await a.call('summary'));
  assert.ok(Array.isArray(summary.recent) && Array.isArray(summary.byKey));
  const rows = summary.recent.filter(record);
  const byKey = summary.byKey.filter(record);
  assert.equal(rows.length, requests.length);
  assert.equal(new Set(requests.map(([id]) => id)).size, requests.length);
  for (const [id, key, status, counts] of requests) {
    const row = rows.find((r) => r.id === id);
    assert.equal(row?.keyId, key.keyId);
    assert.equal(row?.status, status);
    assert.equal(row?.code, status === 'error' ? 429 : 200);
    assert.equal(row?.funding, 'free');
    assert.equal(row?.heldMicros, 0);
    assert.equal(row?.input, counts?.input ?? null);
    assert.equal(row?.output, counts?.output ?? null);
    assert.equal(row?.cachedInputTokens, counts?.cachedInputTokens ?? null);
  }
  for (const key of [a, b]) {
    const matched = requests.filter(([, k]) => k === key);
    const completed = matched.filter(([, , status]) => status === 'ok');
    assert.ok(completed.length <= 1);
    const counts = completed[0]?.[3];
    const stat = byKey.find((item) => item.keyId === key.keyId);
    assert.equal(stat?.total, matched.length);
    assert.equal(stat?.success, Number(!!counts));
    assert.equal(stat?.metered, Number(!!counts));
    assert.equal(stat?.input, counts?.input ?? null);
    assert.equal(stat?.output, counts?.output ?? null);
    assert.equal(stat?.cachedInputTokens, counts?.cachedInputTokens ?? null);
  }
}
