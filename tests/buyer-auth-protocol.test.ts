import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';

import {
  BUYER_AUTH_ROUTES,
  buyerProofBytes,
  issueBuyerAccess,
  parseBuyerAuthKey,
  parseBuyerDeviceStart,
  parseBuyerSession,
  verifyBuyerAccess,
} from '@gyblos/protocol/buyer-auth';
import { CONTROL_LIMITS } from '@gyblos/protocol/constants';
import vector from '@gyblos/protocol/vectors/buyer-auth-v1.json' with { type: 'json' };

const { key, buyerNodeId, now, header, claims, signature } = vector;
const token = [
  Buffer.from(JSON.stringify(header)).toString('base64url'),
  Buffer.from(JSON.stringify(claims)).toString('base64url'),
  signature,
].join('.');

void test('buyer credential vector requires the signed issuer, trusted key, peer and five minute window', async () => {
  assert.equal(await verifyBuyerAccess(token, buyerNodeId, [key], now), true);
  assert.equal(
    await verifyBuyerAccess(token, buyerNodeId, [key], now + 299999),
    true,
  );
  assert.equal(
    await verifyBuyerAccess(token, buyerNodeId, [key], now + 300000),
    false,
  );
  const earliest = now - CONTROL_LIMITS.clockSkewMs;
  assert.ok(await verifyBuyerAccess(token, buyerNodeId, [key], earliest));
  assert.equal(
    await verifyBuyerAccess(token, buyerNodeId, [key], earliest - 1),
    false,
  );
  assert.equal(await verifyBuyerAccess(token, buyerNodeId, [], now), false);
  assert.equal(
    await verifyBuyerAccess(
      token,
      buyerNodeId,
      [{ ...key, kid: 'different' }],
      now,
    ),
    false,
  );
  assert.equal(
    await verifyBuyerAccess(token, 'cc'.repeat(32), [key], now),
    false,
  );
  for (const bad of [
    null,
    {},
    token + '.',
    token + '=',
    token.slice(0, -4) + 'aaaa',
    'x'.repeat(4096),
  ])
    assert.equal(await verifyBuyerAccess(bad, buyerNodeId, [key], now), false);
});

void test('issuer signs a canonical compact token with only public node claims', async () => {
  const pair = generateKeyPairSync('ed25519');
  const publicKey = Buffer.from(
    pair.publicKey.export({ format: 'jwk' }).x!,
    'base64url',
  ).toString('hex');
  const issued = await issueBuyerAccess(
    key.kid,
    buyerNodeId,
    now + 119,
    async (bytes) => sign(null, bytes, pair.privateKey),
  );
  assert.equal(issued.expiresAt, now + 300000);
  assert.deepEqual(
    issued.accessToken.split('.').slice(0, 2),
    token.split('.').slice(0, 2),
  );
  assert.equal(
    await verifyBuyerAccess(
      issued.accessToken,
      buyerNodeId,
      [{ ...key, publicKey }],
      now + 119,
    ),
    true,
  );
  assert.equal(
    await verifyBuyerAccess(issued.accessToken, buyerNodeId, [key], now + 119),
    false,
  );
});

void test('auth parsers reject untrusted device links, response fields and malformed keys', () => {
  assert.deepEqual(parseBuyerAuthKey(key), key);
  assert.throws(() => parseBuyerAuthKey({ ...key, publicKey: 'bad' }));
  const device = {
    deviceToken: 'ab'.repeat(32),
    userCode: 'ABCD-1234',
    verificationUri: 'https://github.com/login/device',
    expiresIn: 900,
    interval: 5,
  };
  assert.deepEqual(parseBuyerDeviceStart(device), device);
  assert.throws(() =>
    parseBuyerDeviceStart({
      ...device,
      verificationUri: 'https://example.invalid',
    }),
  );
  assert.throws(() =>
    parseBuyerDeviceStart({ ...device, userCode: '\x1b[31m' }),
  );
  assert.throws(() => parseBuyerSession({ accountId: 1, privileged: true }));
});

void test('the buyer proof domain and canonical fields pin each signed operation', () => {
  const token = '12'.repeat(32);
  for (const [route, path] of [
    [BUYER_AUTH_ROUTES.COMPLETE, '/v1/sessions/complete'],
    [BUYER_AUTH_ROUTES.REFRESH, '/v1/sessions/refresh'],
  ] as const) {
    const expected =
      'gyblos/buyer-session-proof/v1\n' +
      JSON.stringify({ buyerNodeId, route: path, token });
    assert.deepEqual(
      buyerProofBytes(route, buyerNodeId, token),
      new TextEncoder().encode(expected),
    );
  }
});

void test('both credit proofs bind the published welcome terms', () => {
  const token = '12'.repeat(32);
  const offerDigest =
    '8c8f6c4b4047a1202322e1b9f93a3ed4ba79262d4ca8841187cdec6546a4d1b6';
  for (const route of [
    BUYER_AUTH_ROUTES.CREDIT_CLAIM,
    BUYER_AUTH_ROUTES.CREDIT_STATUS,
  ] as const) {
    const expected =
      'gyblos/buyer-session-proof/v1\n' +
      JSON.stringify({ buyerNodeId, offerDigest, route, token });
    assert.deepEqual(
      buyerProofBytes(route, buyerNodeId, token),
      new TextEncoder().encode(expected),
    );
  }
});
