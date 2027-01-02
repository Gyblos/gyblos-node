import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { TestContext } from 'node:test';

import type { GatewayPorts } from '@gyblos/gateway/edge';

import { asMap, sampleChat, setupConsole } from './gateway';

export const freshSecret = () => randomBytes(32).toString('hex');
export const sharedSlot = (id = 'free-a') => ({
  id,
  secret: freshSecret(),
  models: [sampleChat.model],
});
export async function openGateway(
  t: TestContext,
  bridge?: GatewayPorts['bridge'],
  createdAt?: string,
) {
  const codes = new Map<string, number>();
  const identities = new Map<string, number>();
  const f = await setupConsole({
    ...(bridge && { bridge }),
    upstream: async (request) => {
      if (request.url === 'https://github.com/login/oauth/access_token') {
        const code = new URLSearchParams(await request.text()).get('code');
        assert.ok(code);
        const id = codes.get(code);
        assert.ok(id !== undefined);
        codes.delete(code);
        const token = freshSecret();
        identities.set('Bearer ' + token, id);
        return Response.json({
          access_token: token,
          token_type: 'bearer',
          scope: '',
        });
      }
      assert.equal(request.url, 'https://api.github.com/user');
      const authorization = request.headers.get('authorization');
      assert.ok(authorization);
      const github = identities.get(authorization);
      assert.ok(github !== undefined);
      identities.delete(authorization);
      return Response.json({
        id: github,
        login: 'untrusted-name',
        created_at: createdAt,
      });
    },
  });
  t.after(() => f.db.raw.close());
  const slot = sharedSlot();
  const env = Object.assign(f.env, {
    ACCOUNTS: '[]',
    OPEN_SIGNUP: '1',
    CREDITS_ENABLED: '0',
    STRIPE_ENABLED: '0',
    GITHUB_CLIENT_ID: freshSecret(),
    GITHUB_CLIENT_SECRET: freshSecret(),
    SHARED_BUYERS: JSON.stringify([slot]),
  });
  async function signIn(id: number) {
    const start = await f.request('/api/console/github', {});
    assert.equal(start.status, 200);
    const url = new URL(String((await asMap(start)).url));
    const state = url.searchParams.get('state');
    assert.ok(state);
    const proof = start.headers
      .getSetCookie()
      .map((row) => row.split(';')[0])
      .join('; ');
    const code = freshSecret();
    codes.set(code, id);
    const callback = await f.app.request(
      env.ORIGIN +
        '/api/auth/github/callback?' +
        new URLSearchParams({ state, code }),
      { headers: { cookie: proof } },
      env,
    );
    return callback.headers
      .getSetCookie()
      .find((line) => line.includes('session_token='))
      ?.split(';')[0];
  }
  async function join(id: number, limit = 10, managed = false) {
    const cookie = await signIn(id);
    assert.ok(cookie);
    const { workspace: current } = await asMap(
      await f.request('/api/console/summary', undefined, cookie),
    );
    assert.ok(typeof current === 'string');
    const consoleCall = (
      path: string,
      body?: unknown,
      workspace: string = current,
    ) =>
      f.request(
        '/api/console/' + path,
        body,
        cookie,
        '',
        env.ORIGIN,
        workspace,
      );
    const key = await consoleCall('keys', {
      name: 'key-' + id,
      limit,
      external: false,
      ...(managed && { managed }),
    });
    assert.equal(key.status, 201);
    const { id: keyId, secret } = await asMap(key);
    assert.ok(typeof secret === 'string' && typeof keyId === 'string');
    const api = (path: string, body?: unknown) =>
      f.request('/v1/' + path, body, '', secret);
    return {
      cookie,
      secret,
      keyId,
      consoleCall,
      api,
      chat: (body: unknown = sampleChat) => api('chat/completions', body),
    };
  }
  return { ...f, env, slot, signIn, join };
}
