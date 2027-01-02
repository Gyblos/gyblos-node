import assert from 'node:assert/strict';
import { before, test, type TestContext } from 'node:test';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import { CONTROL_CODES } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';

import {
  BLOCK_TEXT,
  blockTestMeter,
  configureBlockEngine,
} from '../support/batch-block-product';
import { batchDeferred } from '../support/batch-deferred';
import { batchOfferFixture } from '../support/batch-iroh-offer';
import { sessionRig } from '../support/batch-session';
import { current, pinnedPeer } from '../support/channel-beta';
import { endpoint, within } from '../support/native-fixture';

let legacy: typeof current;
before(async () => {
  legacy = await pinnedPeer('beta19');
});

async function exercise(
  t: TestContext,
  client: typeof current,
  server: typeof current,
  width?: number,
) {
  const profile = width ? SESSION_BLOCKS.windowAlpn : SESSION_BLOCKS.alpn;
  const seller = await endpoint(undefined, [profile]);
  const caller = await endpoint(undefined, [profile]);
  const f = await sessionRig({
    buyerNodeId: caller.id().toString(),
    sellerNodeId: seller.id().toString(),
    maxInFlight: width,
    depositAtomic: '10000',
  });
  const offers = await batchOfferFixture(f.terms, f.owner, f.now);
  configureBlockEngine(offers);
  const trust = {
    owner: f.terms.owner,
    nodeId: f.terms.sellerNodeId,
    now: f.now(),
  };
  const quote = (i: number) =>
    offers.quote(i, width ? { blockWindow: width } : {});
  const openingQuote = await quote(0);
  await client.verifyOfferV2(openingQuote, trust);
  await f.dispose();
  const wallet = await client.createBatchBuyer(f.buyerOptions);
  const sellerOptions = { ...f.sellerOptions, closing: async () => false };
  const backend = await server.createBatchSeller(sellerOptions);
  const host = await server.startSellerSessionHost({
    registry: {
      list: async () => [],
      permits: async (peer) => peer === f.terms.buyerNodeId,
      backend: () => ({
        inspect: () => server.inspectBatchSession(f.sellerOptions.paths),
        create: async () => backend,
      }),
      async dispose() {},
    },
    description: f.terms,
    owner: f.terms.owner,
    nodeId: f.terms.sellerNodeId,
    maxOperations: 2,
    blockWindow: width,
    offers: () => [offers.live],
    now: f.now,
    blockTargetTokens: 2,
  });
  const transport = server.serveSellerTransport(
    seller,
    { free: undefined, batchSessions: host.service },
    {
      relayOnly: false,
      limits: {
        transport: TRANSPORT_LIMITS,
        maxFreeBuyers: 1,
        maxConcurrentRequests: 2,
      },
    },
  );
  const buyer = client.createBuyerBatchSession({
    endpoint: caller,
    destination: seller.addr(),
    terms: f.terms,
    buyer: wallet,
    meter: blockTestMeter,
    now: f.now,
    unresolved: async () => false,
    verify: async (offer) => {
      await client.verifyOfferV2(offer, trust);
    },
    observe: f.sellerOptions.observe,
    openingQuote,
  });
  t.after(async () => {
    await buyer.disconnect();
    await buyer.settled();
    await caller.close();
    await transport.close();
    await host.close();
    await wallet.dispose();
    await backend.dispose();
  });
  const run = async (i: number) =>
    within(buyer.execute(await quote(i), offers.input), 12000);
  assert.equal((await run(1)).text, BLOCK_TEXT);
  const started = batchDeferred<void>();
  const resume = batchDeferred<void>();
  const pending = buyer.execute(
    await quote(2),
    offers.input,
    t.signal,
    async () => {
      started.resolve();
      await resume.promise;
    },
  );
  try {
    assert.equal(
      await within(Promise.race([started.promise, pending]), 12000),
      undefined,
    );
    if (width) assert.equal((await run(3)).text, BLOCK_TEXT);
    else await assert.rejects(run(3), { code: SESSION_CODES.BUSY });
  } finally {
    resume.resolve();
  }
  assert.equal((await within(pending, 12000)).text, BLOCK_TEXT);
  if (!width) assert.equal((await run(4)).text, BLOCK_TEXT);
  await buyer.settled();
  assert.equal(offers.generations(), 3);
  assert.deepEqual(f.calls, ['deposit']);
  assert.equal(wallet.snapshot().reservedAtomic, '0');
  assert.equal(wallet.snapshot().cumulativeAtomic, '240');
  assert.equal((await within(buyer.close(), 12000)).chargedAtomic, '240');
}

for (const buyer of ['beta19', 'current'] as const)
  for (const seller of ['beta19', 'current'] as const)
    void test(`${buyer} buyer and ${seller} seller stay sequential over Iroh without a signed window`, (t) =>
      exercise(
        t,
        buyer === 'current' ? current : legacy,
        seller === 'current' ? current : legacy,
      ));

void test('T01 current buyer and seller overlap requests only with a signed window over Iroh', (t) =>
  exercise(t, current, current, 2));

void test('beta19 accepts a sequential offer and rejects a signed window before opening', async (t) => {
  const f = await sessionRig();
  t.after(() => f.dispose());
  const offers = await batchOfferFixture(f.terms, f.owner, f.now);
  const trust = {
    owner: f.terms.owner,
    nodeId: f.terms.sellerNodeId,
    now: f.now(),
  };
  await legacy.verifyOfferV2(await offers.quote(1), trust);
  for (const blockWindow of [2, 500]) {
    const offer = await offers.quote(blockWindow, { blockWindow });
    await current.verifyOfferV2(offer, trust);
    await assert.rejects(legacy.verifyOfferV2(offer, trust), {
      code: CONTROL_CODES.INVALID,
    });
  }
  assert.deepEqual(f.calls, []);
});

void test('a session/7 buyer limited to 32 refuses larger signed windows without silently narrowing them', async (t) => {
  const limited = await pinnedPeer('window32');
  const f = await sessionRig();
  t.after(() => f.dispose());
  const offers = await batchOfferFixture(f.terms, f.owner, f.now);
  const trust = {
    owner: f.terms.owner,
    nodeId: f.terms.sellerNodeId,
    now: f.now(),
  };
  const compatible = await offers.quote(32, { blockWindow: 32 });
  assert.equal(
    (await limited.verifyOfferV2(compatible, trust)).blockWindow,
    32,
  );
  for (const blockWindow of [33, 500]) {
    const offer = await offers.quote(blockWindow, { blockWindow });
    assert.equal(
      (await current.verifyOfferV2(offer, trust)).blockWindow,
      blockWindow,
    );
    await assert.rejects(limited.verifyOfferV2(offer, trust), {
      code: CONTROL_CODES.INVALID,
    });
  }
  assert.deepEqual(f.calls, []);
});
