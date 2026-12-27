import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { type TestContext } from 'node:test';

import { createAuthWorker } from '@gyblos/buyer-auth/worker';
import {
  buyerProofBytes,
  BUYER_AUTH_ERRORS as ERROR,
  BUYER_AUTH_LIMITS as LIMIT,
  parseBuyerAuthError,
  parseBuyerDeviceStart,
  BUYER_AUTH_ROUTES as PATH,
} from '@gyblos/protocol/buyer-auth';

import { createSqliteCreditsD1 } from './free-credits-d1';

export const DIAGNOSTIC = 'BUYER_AUTH_UNAVAILABLE';
const pair = generateKeyPairSync('ed25519');
export const nodeId = Buffer.from(
  pair.publicKey.export({ format: 'jwk' }).x!,
  'base64url',
).toString('hex');
const clock = 1_800_000_000_000;
export const upstreamDetail = 'synthetic-provider-detail';
export const LEASE_MS = 30_000;

export function fixture(t: TestContext) {
  const database = createSqliteCreditsD1(
    new URL('../../apps/buyer-auth/migrations/', import.meta.url),
  );
  t.after(() => database.raw.close());
  const keys = generateKeyPairSync('ed25519');
  const warnings = t.mock.method(console, 'warn', () => undefined);
  const state = {
    now: clock,
    start: async (): Promise<Response> =>
      Response.json({
        device_code: 'synthetic-device-code',
        user_code: 'BCDF-1234',
        verification_uri: LIMIT.verificationUri,
        expires_in: 900,
        interval: 5,
      }),
    poll: async (): Promise<Response> =>
      Response.json({ access_token: 'synthetic-oauth-token' }),
    profile: async (): Promise<Response> => Response.json({ id: 42 }),
  };
  const bindings: Record<string, unknown> = {
    AUTH_DB: database,
    AUTH_NODE_LIMITER: { limit: async () => ({ success: true }) },
    AUTH_ACCOUNT_LIMITER: { limit: async () => ({ success: true }) },
    AUTH_IP_LIMITER: { limit: async () => ({ success: true }) },
    AUTH_GITHUB_CLIENT_ID: 'test',
    AUTH_KEY_ID: 'test',
    AUTH_SIGNING_KEY: keys.privateKey
      .export({ type: 'pkcs8', format: 'der' })
      .toString('base64'),
  };
  const worker = createAuthWorker(
    () => state.now,
    async (url, init) => {
      assert.equal(init.redirect, 'manual');
      if (url === 'https://github.com/login/device/code') return state.start();
      if (url === 'https://github.com/login/oauth/access_token')
        return state.poll();
      assert.equal(url, 'https://api.github.com/user');
      return state.profile();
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
    const device = parseBuyerDeviceStart(await response.json());
    state.now += device.interval * 1000;
    return {
      deviceToken: device.deviceToken,
      userCode: device.userCode,
      body: {
        deviceToken: device.deviceToken,
        nodeProof: sign(
          null,
          buyerProofBytes(PATH.COMPLETE, nodeId, device.deviceToken),
          pair.privateKey,
        ).toString('hex'),
      },
    };
  }
  return { state, post, begin, bindings, warnings, database };
}

export type Warnings = ReturnType<typeof fixture>['warnings'];

export async function assertUnavailable(
  response: Response,
  warnings: Warnings,
  expected: readonly string[],
  canaries: readonly string[],
) {
  assert.equal(response.status, 503);
  assert.equal(parseBuyerAuthError(await response.json()), ERROR.UNAVAILABLE);
  const calls = warnings.mock.calls.map((call) => call.arguments);
  assert.deepEqual(calls, [[DIAGNOSTIC, ...expected]]);
  const logged = JSON.stringify(calls);
  for (const canary of canaries) assert.equal(logged.includes(canary), false);
}
