import assert from 'node:assert/strict';
import test from 'node:test';

import { createControlQuote } from '@gyblos/core/control-quotes';
import { createFreeQuoter } from '@gyblos/model-verifier/quotes';
import {
  CONTROL_METHODS,
  EXECUTION_PROFILES,
} from '@gyblos/protocol/constants';
import type { ControlQuery } from '@gyblos/protocol/control-types';
import { parseOfferV2 } from '@gyblos/protocol/offer-v2';
import { signPublicV2 } from '@gyblos/protocol/public-v2';

import { controlFixture } from './support/control-fixture';
import { PUBLIC_TEST_NOW } from './support/public-records';

async function seller() {
  const fixture = await controlFixture(true);
  let catalogs = 0;
  const exchange = async (query: ControlQuery) => {
    if (query.method === CONTROL_METHODS.CATALOG) {
      catalogs++;
      return { method: query.method, catalog: fixture.context.catalog };
    }
    if (query.method !== CONTROL_METHODS.OFFER) throw new Error('unexpected');
    return {
      method: query.method,
      offer: await createControlQuote(
        query,
        fixture.context,
        fixture.ownerSigner,
      ),
    };
  };
  const { owner, nodeId, relayAllowed } = fixture.trust();
  const quoter = createFreeQuoter(
    exchange,
    { owner, nodeId, relayAllowed },
    fixture.catalog.models[0]!.modelId,
    {
      address: fixture.request.params.buyer,
      nodeId: fixture.context.remoteNodeId,
    },
    () => PUBLIC_TEST_NOW,
  );
  return {
    fixture,
    quoter,
    catalogs: () => catalogs,
    async renew() {
      const record = fixture.context.catalog.record;
      fixture.context.catalog = await signPublicV2(
        { ...fixture.catalog, sequence: record.sequence + 1 },
        fixture.nodeSigner,
      );
    },
  };
}

void test('the verifier skips an incompatible variant and requests the shared profile', async () => {
  const run = await seller();
  const f = run.fixture;
  const model = f.catalog.models[0]!;
  f.context.catalog = await signPublicV2(
    {
      ...f.catalog,
      models: [
        { ...model, variant: 'future', profiles: ['other-v1'] },
        { ...model, profiles: [EXECUTION_PROFILES.BASE] },
      ],
    },
    f.nodeSigner,
  );
  const selection = await run.quoter.open();
  assert.equal(selection.variant, model.variant);
  assert.equal(
    parseOfferV2((await run.quoter.quote(100)).offer).profile,
    EXECUTION_PROFILES.BASE,
  );
});

void test('a free quote follows a catalog the seller renewed during the run', async () => {
  const run = await seller();
  const selection = await run.quoter.open();
  assert.equal(selection.modelId, run.fixture.catalog.models[0]!.modelId);
  const first = parseOfferV2((await run.quoter.quote(100)).offer);
  await run.renew();
  const second = parseOfferV2((await run.quoter.quote(100)).offer);
  assert.notEqual(second.catalogDigest, first.catalogDigest);
  assert.equal(run.catalogs(), 2);
});

void test('the verifier answers an enforcing seller challenge only for a free offer', async (t) => {
  const { createSellerControlService } = await import('@gyblos/node/control');
  const { matchControlResponse } =
    await import('@gyblos/protocol/control-response');
  const f = await controlFixture(true);
  const peer = f.context.remoteNodeId;
  const proof = 'synthetic-proof';
  const service = createSellerControlService({
    context: f.context,
    nodeSigner: f.nodeSigner,
    ownerSigner: f.ownerSigner,
    verifyBuyerAccess: async (token, node) =>
      token === proof && node === peer ? PUBLIC_TEST_NOW + 5000 : undefined,
  });
  const frames: unknown[] = [];
  const exchange = async (query: ControlQuery, frame: unknown = query) => {
    frames.push(frame);
    return matchControlResponse(
      await service.respond(frame, peer, t.signal),
      query,
    );
  };
  const quoter = createFreeQuoter(
    exchange,
    f.trust(),
    f.catalog.models[0]!.modelId,
    { address: f.request.params.buyer, nodeId: peer },
    () => PUBLIC_TEST_NOW,
    async () => proof,
  );
  await quoter.open();
  const result = await quoter.quote(100);
  assert.equal(result.offer.buyerAccess, true);
  assert.equal(result.offer.maxAtomic, '0');
  assert.equal(frames.length, 3);
  assert.ok(!JSON.stringify(frames.slice(0, 2)).includes(proof));
  assert.ok(JSON.stringify(frames[2]).includes(proof));
  assert.ok(!JSON.stringify(result).includes(proof));
});

void test('verifier access is short lived, node-bound and revoked on close', async (t) => {
  const { SecretKey } = await import('@number0/iroh');
  const secret = SecretKey.generate();
  const { verifierAccess } = await import('@gyblos/model-verifier/access');
  const { default: vector } = await import(
    '@gyblos/protocol/vectors/buyer-auth-v1.json',
    { with: { type: 'json' } }
  );
  const { session } = await import('./support/buyer-session');
  const calls: string[] = [];
  const { BUYER_AUTH_ROUTES: R } = await import('@gyblos/protocol/buyer-auth');
  let now = vector.now;
  const logouts: unknown[] = [];
  const rotated = 'cd'.repeat(32);
  const create = (node: string) =>
    verifierAccess(
      { id: () => node, secretKey: () => secret },
      {
        keys: [vector.key],
        now: () => now,
        wait: async () => {},
        display: () => {},
        request: async (route, body) => {
          calls.push(route);
          if (route === R.START) {
            assert.deepEqual(body, { buyerNodeId: node });
            return {
              deviceToken: 'aa'.repeat(32),
              userCode: 'DEMO-1234',
              verificationUri: 'https://github.com/login/device',
              expiresIn: 900,
              interval: 5,
            };
          }
          if (route === R.REFRESH) {
            assert.deepEqual(Object.keys(body).sort(), [
              'nodeProof',
              'refreshToken',
            ]);
            assert.equal(body.refreshToken, session.refreshToken);
            assert.equal(typeof body.nodeProof, 'string');
            return { ...session, refreshToken: rotated };
          }
          if (route === R.LOGOUT) {
            logouts.push(body);
            return { revoked: true };
          }
          return session;
        },
      },
    );
  const access = create(vector.buyerNodeId);
  assert.equal(await access.token(), session.accessToken);
  assert.equal(await access.token(), session.accessToken);
  now = session.expiresAt - 10000;
  assert.equal(await access.token(), session.accessToken);
  await access.close();
  assert.deepEqual(calls, [R.START, R.COMPLETE, R.REFRESH, R.LOGOUT]);
  const { MODEL_VERIFIER_CODES } =
    await import('@gyblos/model-verifier/constants');
  const output = t.mock.method(console, 'error', () => {});
  const wrong = create('ff'.repeat(32));
  await assert.rejects(wrong.token(), {
    code: MODEL_VERIFIER_CODES.AUTH_REQUIRED,
  });
  await wrong.close();
  assert.deepEqual(logouts, [
    { refreshToken: rotated, all: false },
    { refreshToken: session.refreshToken, all: false },
  ]);
  const log = JSON.stringify(output.mock.calls.map((call) => call.arguments));
  assert.ok(log.includes(MODEL_VERIFIER_CODES.AUTH_REQUIRED));
  assert.ok(!log.includes(session.accessToken));
  assert.ok(!log.includes(session.refreshToken));
});

void test('quotes refresh when the seller switches between implicit and explicit base support', async () => {
  const run = await seller();
  await run.quoter.open();
  const f = run.fixture;
  f.context.catalog = await signPublicV2(
    {
      ...f.catalog,
      sequence: f.catalog.sequence + 1,
      models: f.catalog.models.map((model) => ({
        ...model,
        profiles: [EXECUTION_PROFILES.BASE],
      })),
    },
    f.nodeSigner,
  );
  assert.equal(
    parseOfferV2((await run.quoter.quote(100)).offer).profile,
    EXECUTION_PROFILES.BASE,
  );
  await run.renew();
  assert.equal(
    parseOfferV2((await run.quoter.quote(100)).offer).profile,
    undefined,
  );
  assert.equal(run.catalogs(), 3);
});
