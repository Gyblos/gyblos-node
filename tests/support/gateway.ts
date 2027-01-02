import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

import { createGateway, type GatewayPorts } from '@gyblos/gateway/edge';

import { createSqliteD1 } from './d1-sqlite';

export async function setupConsole(custom: Partial<GatewayPorts> = {}) {
  const db = await createSqliteD1();
  assert.ok(db);
  const folder = new URL('../../apps/gateway/migrations/', import.meta.url);
  for (const file of readdirSync(folder)
    .filter((path) => path.endsWith('.sql'))
    .sort())
    db.raw.exec(readFileSync(new URL(file, folder), 'utf8'));
  const url = 'https://gateway.example.com';
  const env = {
    DB: db,
    ORIGIN: url,
    API_ORIGIN: 'https://api.example.com',
    ACCOUNTS: JSON.stringify([
      { login: 'pilot', id: '7', secret: randomBytes(32).toString('hex') },
      { login: 'guest', id: '8', secret: randomBytes(32).toString('hex') },
    ]),
    AUTH_SECRET: randomBytes(32).toString('hex'),
    BYOK_MASTER: randomBytes(32).toString('base64'),
  };
  const calls: string[] = [];
  const app = createGateway({
    bridge: async (a, command) => {
      calls.push(command);
      if (command === 'start')
        return Response.json({ userCode: 'ABCD-1234', expiresIn: 900 });
      if (command === 'poll') return Response.json({ accountId: a.id });
      if (command === 'models')
        return Response.json({ models: [{ id: 'qwen3-0.6b', trial: false }] });
      if (command === 'chat')
        return Response.json({
          id: 'hi',
          choices: [{ message: { content: 'result-canary' } }],
          usage: { prompt_tokens: 7, completion_tokens: 12 },
        });
      return Response.json({}, { status: 404 });
    },
    upstream: async () => Response.json({ error: 'external-error' }),
    ...custom,
  });
  const invited = new Map<string, string>();
  const request = async (
    path: string,
    body?: unknown,
    cookie = '',
    key = '',
    origin = url,
    workspace = invited.get(cookie),
    revision?: string,
  ) => {
    const headers = new Headers();
    if (cookie) headers.set('cookie', cookie);
    if (key) headers.set('Authorization', 'Bearer ' + key);
    else {
      headers.set('origin', origin);
      headers.set('x-gyblos-console', '1');
      if (workspace) headers.set('x-gyblos-workspace', workspace);
      if (revision) headers.set('x-gyblos-consent-revision', revision);
    }
    if (body !== undefined) headers.set('content-type', 'application/json');
    return app.request(
      (key ? env.API_ORIGIN : url) + path,
      {
        method: body === undefined ? 'GET' : 'POST',
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      env,
    );
  };
  const session = async (login = 'pilot') => {
    const start = await request('/api/console/device', { login });
    assert.equal(start.status, 200);
    const challenge = start.headers.get('set-cookie')?.split(';')[0];
    assert.ok(challenge);
    const waitUntil = Date.now() + 15000;
    let answer = await request('/api/auth/device', {}, challenge);
    while (answer.status === 202 && Date.now() < waitUntil) {
      await delay(150);
      answer = await request('/api/auth/device', {}, challenge);
    }
    assert.equal(answer.status, 200);
    const cookie = answer.headers
      .getSetCookie()
      .find((line) => line.includes('session_token='))
      ?.split(';')[0];
    assert.ok(cookie);
    invited.set(cookie, login === 'pilot' ? '7' : '8');
    return cookie;
  };
  return { app, session, request, calls, db, env };
}
export const sampleChat = {
  model: 'qwen3-0.6b',
  messages: [{ role: 'user', content: 'request-canary' }],
};
export async function asMap(res: Response) {
  const body: unknown = await res.json();
  assert.ok(body && typeof body === 'object' && !Array.isArray(body));
  return body as Record<string, unknown>;
}
