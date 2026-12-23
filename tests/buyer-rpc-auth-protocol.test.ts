import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';

import {
  BUYER_AUTH_ROUTES,
  buyerProofBytes,
  issueBuyerRpcAccess,
  verifyBuyerAccess,
  verifyBuyerRpcAccess,
} from '@gyblos/protocol/buyer-auth';
import { CONTROL_LIMITS } from '@gyblos/protocol/constants';
import access from '@gyblos/protocol/vectors/buyer-auth-v1.json' with { type: 'json' };
import vector from '@gyblos/protocol/vectors/buyer-rpc-v1.json' with { type: 'json' };

const { key, buyerNodeId, accountId, now, header, claims, signature } = vector;
const compact = (head: unknown, body: unknown, sig: string) =>
  [
    Buffer.from(JSON.stringify(head)).toString('base64url'),
    Buffer.from(JSON.stringify(body)).toString('base64url'),
    sig,
  ].join('.');
const token = compact(header, claims, signature);
const accessToken = compact(access.header, access.claims, access.signature);

void test('the RPC token vector names its node and account within the five minute window', async () => {
  assert.deepEqual(await verifyBuyerRpcAccess(token, [key], now), {
    buyerNodeId,
    accountId,
    expiresAt: now + 300000,
  });
  assert.ok(await verifyBuyerRpcAccess(token, [key], now + 299999));
  assert.equal(
    await verifyBuyerRpcAccess(token, [key], now + 300000),
    undefined,
  );
  const earliest = now - CONTROL_LIMITS.clockSkewMs;
  assert.equal(
    (await verifyBuyerRpcAccess(token, [key], earliest))?.expiresAt,
    now + 300000,
  );
  assert.equal(
    await verifyBuyerRpcAccess(token, [key], earliest - 1),
    undefined,
  );
  assert.equal(await verifyBuyerRpcAccess(token, [], now), undefined);
  assert.equal(
    await verifyBuyerRpcAccess(token, [{ ...key, kid: 'different' }], now),
    undefined,
  );
  for (const bad of [
    null,
    {},
    token + '.',
    token + '=',
    token.slice(0, -4) + 'aaaa',
    'x'.repeat(4096),
  ])
    assert.equal(await verifyBuyerRpcAccess(bad, [key], now), undefined);
});

void test('an access token is not an RPC token and an RPC token is not an access token', async () => {
  assert.equal(
    await verifyBuyerRpcAccess(accessToken, [access.key], access.now),
    undefined,
  );
  assert.equal(await verifyBuyerAccess(token, buyerNodeId, [key], now), false);
});

void test('an RPC token whose claims differ from the canonical set is refused', async () => {
  const pair = generateKeyPairSync('ed25519');
  const publicKey = Buffer.from(
    pair.publicKey.export({ format: 'jwk' }).x!,
    'base64url',
  ).toString('hex');
  const signed = (head: unknown, body: unknown) => {
    const input = compact(head, body, '').slice(0, -1);
    return (
      input +
      '.' +
      sign(null, Buffer.from(input), pair.privateKey).toString('base64url')
    );
  };
  const trusted = [{ kid: key.kid, publicKey }];
  assert.ok(await verifyBuyerRpcAccess(signed(header, claims), trusted, now));
  for (const body of [
    { ...claims, aud: 'gyblos-inference' },
    { ...claims, acct: '0123' },
    { ...claims, acct: 123456789 },
    { ...claims, sub: 'AB'.repeat(32) },
    { ...claims, exp: claims.exp + 1 },
    { ...claims, extra: true },
    {
      aud: claims.aud,
      exp: claims.exp,
      iat: claims.iat,
      iss: claims.iss,
      sub: claims.sub,
    },
  ])
    assert.equal(
      await verifyBuyerRpcAccess(signed(header, body), trusted, now),
      undefined,
    );
  assert.equal(
    await verifyBuyerRpcAccess(
      signed({ ...header, typ: 'gyblos-buyer+jwt' }, claims),
      trusted,
      now,
    ),
    undefined,
  );
});

void test('the issuer signs an RPC token with exactly the vector claims', async () => {
  const pair = generateKeyPairSync('ed25519');
  const publicKey = Buffer.from(
    pair.publicKey.export({ format: 'jwk' }).x!,
    'base64url',
  ).toString('hex');
  const issued = await issueBuyerRpcAccess(
    key.kid,
    buyerNodeId,
    accountId,
    now + 119,
    async (bytes) => sign(null, bytes, pair.privateKey),
  );
  assert.equal(issued.expiresAt, now + 300000);
  assert.deepEqual(
    issued.rpcToken.split('.').slice(0, 2),
    token.split('.').slice(0, 2),
  );
  assert.ok(
    await verifyBuyerRpcAccess(
      issued.rpcToken,
      [{ kid: key.kid, publicKey }],
      now,
    ),
  );
  await assert.rejects(
    issueBuyerRpcAccess(
      key.kid,
      buyerNodeId,
      'not-an-account',
      now,
      async () => new Uint8Array(64),
    ),
  );
});

void test('an RPC token request is signed under its own route, apart from refresh', () => {
  const refreshToken = '12'.repeat(32);
  assert.equal(BUYER_AUTH_ROUTES.RPC, '/v1/sessions/rpc');
  assert.deepEqual(
    buyerProofBytes(BUYER_AUTH_ROUTES.RPC, buyerNodeId, refreshToken),
    new TextEncoder().encode(
      'gyblos/buyer-session-proof/v1\n' +
        JSON.stringify({
          buyerNodeId,
          route: '/v1/sessions/rpc',
          token: refreshToken,
        }),
    ),
  );
  assert.notDeepEqual(
    buyerProofBytes(BUYER_AUTH_ROUTES.RPC, buyerNodeId, refreshToken),
    buyerProofBytes(BUYER_AUTH_ROUTES.REFRESH, buyerNodeId, refreshToken),
  );
});
