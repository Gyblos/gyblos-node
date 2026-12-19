import assert from 'node:assert/strict';
import test from 'node:test';

import { createBuyerControlClient } from '@gyblos/buyer/control';
import { createSellerControlService } from '@gyblos/node/control';
import { CONTROL_CODES, CONTROL_VERSION } from '@gyblos/protocol/constants';
import { parseControlQuery } from '@gyblos/protocol/control-requests';
import { verifyOfferV2 } from '@gyblos/protocol/offer-v2';

import { controlFixture } from './support/control-fixture';

const proof = 'synthetic-proof';
const signal = new AbortController().signal;
async function setup(
  free: boolean,
  legacy = false,
  beforeChallenge?: () => Promise<void>,
) {
  const f = await controlFixture(free);
  const observed: unknown[] = [];
  const peer = f.request.params.buyerNodeId;
  const expiresAt = f.context.now() + 2000;
  let signed = 0;
  const service = createSellerControlService({
    context: f.context,
    nodeSigner: f.nodeSigner,
    ownerSigner: async (bytes) => {
      signed++;
      return f.ownerSigner(bytes);
    },
    verifyBuyerAccess: legacy
      ? undefined
      : async (token: string, node: string) =>
          token === proof && node === peer ? expiresAt : undefined,
  });
  const connect = (buyerAccessToken?: () => string | undefined) =>
    createBuyerControlClient(
      {
        localNodeId: peer,
        remoteNodeId: f.catalog.nodeId,
        async exchange(value) {
          observed.push(value);
          if (legacy) parseControlQuery(value);
          if (beforeChallenge && observed.length === 2) await beforeChallenge();
          return service.respond(value, peer, signal);
        },
        async close() {},
      },
      { ...f.trust(), now: f.context.now, buyerAccessToken },
    );
  return {
    ...f,
    connect,
    service,
    observed,
    peer,
    expiresAt,
    signed: () => signed,
  };
}
for (const free of [true, false]) {
  void test(`buyer proof is negotiated before ${free ? 'free' : 'paid'} quote, bounded by access expiry and kept off the signed offer`, async () => {
    const f = await setup(free);
    const access = () => proof;
    const client = f.connect(access);
    const result = await client.requestOffer(f.request.params);
    assert.equal(f.observed.length, 3);
    assert.equal(JSON.stringify(f.observed.slice(0, 2)).includes(proof), false);
    assert.equal(JSON.stringify(f.observed[2]).includes(proof), true);
    assert.equal(JSON.stringify(result).includes(proof), false);
    assert.equal(result.offer.buyerAccess, true);
    assert.equal(result.offer.expiresAt, f.expiresAt);
    assert.equal(f.signed(), 1);
    await verifyOfferV2(result, f.trust());
    const next = f.connect(access);
    await next.useCatalog(f.context.catalog);
    await next.requestOffer(f.request.params);
    assert.equal(f.observed.length, 4);
    f.setNow(f.expiresAt);
    await assert.rejects(next.requestOffer(f.request.params));
    assert.equal(f.signed(), 2);
  });
}
void test('legacy sellers receive only v1 control, without a session proof', async () => {
  const f = await setup(false, true);
  const result = await f.connect(() => proof).requestOffer(f.request.params);
  assert.equal(result.offer.buyerAccess, undefined);
  assert.equal(f.observed.length, 2);
  assert.equal(JSON.stringify(f.observed).includes(proof), false);
});
void test('required proof refuses legacy buyers, invalid proof and a mismatched peer without signing', async () => {
  const f = await setup(false);
  await assert.rejects(f.connect().requestOffer(f.request.params));
  await assert.rejects(
    f.connect(() => 'invalid').requestOffer(f.request.params),
  );
  assert.equal(f.signed(), 0);
  const frame = f.observed.at(-1);
  assert.ok(frame && typeof frame === 'object');
  for (const value of [
    { ...frame, accessToken: proof, requestId: 'd'.repeat(32) },
    { ...frame, accessToken: proof, version: CONTROL_VERSION },
    { ...frame, accessToken: proof, extra: true },
  ]) {
    const response = await f.service.respond(value, f.peer, signal);
    assert.ok(response.error);
  }
  const mismatch = await f.service.respond(
    { ...frame, accessToken: proof },
    'b'.repeat(64),
    signal,
  );
  assert.equal(mismatch.error?.code, CONTROL_CODES.POLICY);
  assert.equal(f.signed(), 0);
});
void test('the buyer remembers both authenticated peers after parallel negotiation and reads a fresh token on each quote', async () => {
  let release: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  let arrived = 0;
  const barrier = () => {
    if (++arrived === 2) release();
    return ready;
  };
  const peers = await Promise.all([
    setup(true, false, barrier),
    setup(true, false, barrier),
  ]);
  let current: string | undefined = proof;
  const access = () => current;
  await Promise.all(
    peers.map(async (f) => f.connect(access).requestOffer(f.request.params)),
  );
  current = undefined;
  for (const f of peers) {
    const client = f.connect(access);
    await client.useCatalog(f.context.catalog);
    await assert.rejects(client.requestOffer(f.request.params), {
      code: CONTROL_CODES.ACCESS_REQUIRED,
    });
    assert.equal(f.observed.length, 3);
  }
});
