import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BUYER_AUTH_LIMITS,
  issueBuyerAccess,
} from '@gyblos/protocol/buyer-auth';
import {
  CONTROL_CODES,
  CONTROL_LIMITS,
  CONTROL_METHODS,
} from '@gyblos/protocol/constants';

import { PUBLIC_TEST_NOW, publicFixture } from './support/public-records';
import {
  BUYER_NODE,
  offerControlFixture,
} from './support/seller-offer-control';

void test('seller quote requires a current node-bound proof signed by a trusted issuer', async () => {
  const issuer = publicFixture();
  const kid = 'current';
  const keys = [
    { kid: 'previous', publicKey: publicFixture().catalog.nodeId },
    { kid, publicKey: issuer.catalog.nodeId },
  ];
  const f = await offerControlFixture(undefined, keys);
  assert.equal(
    (await f.quote(f.a.live)).error?.code,
    CONTROL_CODES.ACCESS_REQUIRED,
  );
  const issue = async (node: string, at: number) =>
    (await issueBuyerAccess(kid, node, at, issuer.signer)).accessToken;
  const token = await issue(BUYER_NODE, PUBLIC_TEST_NOW);
  const response = await f.quote(f.a.live, 2, token);
  assert.ok(
    response.result && response.result.method === CONTROL_METHODS.OFFER,
  );
  assert.equal(response.result.offer.offer.buyerAccess, true);
  const latest = PUBLIC_TEST_NOW + CONTROL_LIMITS.clockSkewMs;
  assert.ok(
    (await f.quote(f.a.live, 2, await issue(BUYER_NODE, latest))).result,
  );
  for (const invalid of [
    await issue(BUYER_NODE, latest + BUYER_AUTH_LIMITS.msPerSecond),
    await issue('d'.repeat(64), PUBLIC_TEST_NOW),
    await issue(BUYER_NODE, PUBLIC_TEST_NOW - BUYER_AUTH_LIMITS.accessMs),
    'invalid',
  ]) {
    assert.ok((await f.quote(f.a.live, 3, invalid)).error);
  }
  const unconfigured = await offerControlFixture(undefined, []);
  assert.equal(
    (await unconfigured.quote(unconfigured.a.live)).error?.code,
    CONTROL_CODES.ACCESS_REQUIRED,
  );
  assert.ok((await unconfigured.quote(unconfigured.a.live, 4, token)).error);
});
