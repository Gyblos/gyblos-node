import assert from 'node:assert/strict';

import type { Response as EdgeResponse, Miniflare } from 'miniflare';

import { record } from '@gyblos/gateway/contract';
import { receiver } from '@gyblos/gateway/host';

import {
  api,
  consoleOrigin,
  type startWorker,
} from './gateway-workerd-runtime';

type Runtime = Awaited<ReturnType<typeof startWorker>>;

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

export async function account(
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
  const params = new URLSearchParams({ state, code: github.code(id) });
  const end = await edge.dispatchFetch(
    consoleOrigin + '/api/auth/github/callback?' + params,
    { headers: { cookie: proof }, redirect: 'manual' },
  );
  assert.equal(end.status, 302);
  const session = end.headers
    .getSetCookie()
    .find((line) => line.includes('session_token='))
    ?.split(';')[0];
  assert.ok(session);
  const data = await object(await consoleRequest(edge, 'summary', session));
  const workspace = 'public-' + id;
  assert.equal(data.shared, true);
  assert.equal(data.creditsEnabled, false);
  assert.equal(data.workspace, workspace);
  const call = (path: string, body?: unknown) =>
    consoleRequest(edge, path, session, workspace, body);
  const key = await object(
    await call('keys', { name: 'fixture', limit: 10, external: false }),
    201,
  );
  const { secret, id: keyId } = key;
  assert.ok(typeof secret === 'string' && typeof keyId === 'string');
  const headers = {
    authorization: 'Bearer ' + secret,
    'content-type': 'application/json',
  };
  const models = () => edge.dispatchFetch(api + 'models', { headers });
  const ask = (input: unknown) =>
    edge.dispatchFetch(api + 'chat/completions', {
      headers,
      method: 'POST',
      body: JSON.stringify(input),
    });
  return { call, models, ask, secret, keyId };
}

export async function connect(
  edge: Miniflare,
  slot: Runtime['slot'],
  run: Parameters<typeof receiver>[1],
) {
  const response = await edge.dispatchFetch(consoleOrigin + '/internal/host', {
    headers: {
      upgrade: 'websocket',
      'x-gyblos-account': slot.id,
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
    { account: slot.id },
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
