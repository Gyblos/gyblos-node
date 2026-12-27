import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { type TestContext } from 'node:test';

import { createAuthWorker } from '@gyblos/buyer-auth/worker';
import {
  buyerProofBytes,
  BUYER_AUTH_LIMITS as LIMIT,
  parseBuyerDeviceStart,
  parseBuyerSession,
  BUYER_AUTH_ROUTES as PATH,
  type BuyerProofRoute,
} from '@gyblos/protocol/buyer-auth';

import { createSqliteCreditsD1 } from './free-credits-d1';

const pair = generateKeyPairSync('ed25519');
export const nodeId = Buffer.from(
  pair.publicKey.export({ format: 'jwk' }).x!,
  'base64url',
).toString('hex');
export function proof(
  route: BuyerProofRoute,
  token: string,
  key = pair.privateKey,
) {
  return sign(null, buyerProofBytes(route, nodeId, token), key).toString('hex');
}
export function rotation(refreshToken: string) {
  return { refreshToken, nodeProof: proof(PATH.REFRESH, refreshToken) };
}
const clock = 1_800_000_000_000;
export function sessionCount(
  database: ReturnType<typeof createSqliteCreditsD1>,
) {
  return database.raw.prepare('select * from buyer_sessions').all().length;
}
export const fixture = (t: TestContext, createdAt?: number) => {
  const database = createSqliteCreditsD1(
    new URL('../../apps/buyer-auth/migrations/', import.meta.url),
  );
  t.after(() => database.raw.close());
  const state = {
    now: clock,
    id: 42,
    calls: 0,
    error: '',
    rate: true,
    tokenStatus: 200,
    onProfile: async (): Promise<void> => undefined,
  };
  const keys = generateKeyPairSync('ed25519');
  const key = {
    kid: 'test',
    publicKey: Buffer.from(
      keys.publicKey.export({ format: 'jwk' }).x!,
      'base64url',
    ).toString('hex'),
  };
  const bindings = {
    AUTH_DB: database,
    AUTH_NODE_LIMITER: { limit: async () => ({ success: true }) },
    AUTH_ACCOUNT_LIMITER: { limit: async () => ({ success: true }) },
    AUTH_IP_LIMITER: { limit: async () => ({ success: state.rate }) },
    AUTH_GITHUB_CLIENT_ID: 'test',
    AUTH_KEY_ID: key.kid,
    AUTH_SIGNING_KEY: keys.privateKey
      .export({ type: 'pkcs8', format: 'der' })
      .toString('base64'),
  };
  const worker = createAuthWorker(
    () => state.now,
    async (url, init) => {
      state.calls++;
      assert.equal(init.redirect, 'manual');
      if (url === 'https://github.com/login/device/code') {
        assert.equal(String(init.body), 'client_id=test');
        return Response.json({
          device_code: 'synthetic-device-code',
          user_code: 'BCDF-1234',
          verification_uri: LIMIT.verificationUri,
          expires_in: 900,
          interval: 5,
        });
      }
      if (url === 'https://github.com/login/oauth/access_token') {
        if (state.error) return Response.json({ error: state.error });
        return Response.json(
          { access_token: 'synthetic-oauth-token' },
          { status: state.tokenStatus },
        );
      }
      assert.equal(url, 'https://api.github.com/user');
      assert.equal(
        new Headers(init.headers).get('authorization'),
        'Bearer synthetic-oauth-token',
      );
      await state.onProfile();
      return Response.json({
        id: state.id,
        login: 'synthetic-account',
        created_at: new Date(createdAt ?? state.now).toISOString(),
      });
    },
  );
  const post = (path: string, body: unknown, env: unknown = bindings) =>
    worker.fetch(
      new Request('https://auth.example' + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      env,
    );
  async function begin() {
    const response = await post(PATH.START, { buyerNodeId: nodeId });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const device = parseBuyerDeviceStart(await response.json());
    state.now += device.interval * 1000;
    return {
      deviceToken: device.deviceToken,
      nodeProof: proof(PATH.COMPLETE, device.deviceToken),
    };
  }
  async function login() {
    const response = await post(PATH.COMPLETE, await begin());
    assert.equal(response.status, 200);
    return parseBuyerSession(await response.json());
  }
  return { state, key, database, post, login, begin, worker, bindings };
};
