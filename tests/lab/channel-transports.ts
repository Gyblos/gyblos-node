import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { test } from 'node:test';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import { GenerationSlots } from '@gyblos/core/generation-slots';
import { createBuyerBatchSession } from '@gyblos/node/batch-buyer';
import { observeControlReadiness } from '@gyblos/node/control-readiness';
import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import { serveSellerTransport } from '@gyblos/node/seller-transport';
import { inspectBatchSession } from '@gyblos/payments-upto/batch-session';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import { verifyOfferV2 } from '@gyblos/protocol/offer-v2';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';
import { createHttpsBuyer } from '@gyblos/transport-https';
import type { TransportRoute } from '@gyblos/transport-iroh';
import { TRANSPORT_ROUTES } from '@gyblos/transport-iroh/constants';

import {
  BLOCK_TEXT,
  blockTestMeter,
  configureBlockEngine,
} from '../support/batch-block-product';
import { batchDeferred } from '../support/batch-deferred';
import { batchOfferFixture } from '../support/batch-iroh-offer';
import { sessionRig } from '../support/batch-session';
import { peerIdentity } from '../support/https-peer';
import { peer } from '../support/https-recovery';
import { endpoint, within } from '../support/native-fixture';
import { NATIVE_TEST_OPTIONS } from '../support/native-runtime';

type Rig = Awaited<ReturnType<typeof sessionRig>>;

void test(
  'C04 one seller counts two buyers and offers across native Iroh and HTTPS',
  { ...NATIVE_TEST_OPTIONS, timeout: 30000 },
  async (t) => {
    const cleanup = new AsyncDisposableStack();
    t.after(() => cleanup.disposeAsync());
    t.mock.method(globalThis, 'fetch', async () =>
      assert.fail('External request forbidden'),
    );
    const protocols = [SESSION_BLOCKS.windowAlpn];
    const sellerKey = randomBytes(32);
    const buyerKey = randomBytes(32);
    const secure = await peer(cleanup, sellerKey, protocols);
    const https = createHttpsBuyer(await peerIdentity(buyerKey), secure.dial);
    cleanup.defer(() => https.close());
    const seller = await endpoint([...sellerKey], protocols);
    cleanup.defer(() => seller.close());
    const left = await endpoint([...buyerKey], protocols);
    cleanup.defer(() => left.close());
    const right = await endpoint(undefined, protocols);
    cleanup.defer(() => right.close());
    assert.equal(seller.id().toString(), secure.seller.nodeId);
    assert.equal(left.id().toString(), https.id().toString());
    assert.notEqual(left.id().toString(), right.id().toString());
    assert.equal(seller.addr().relayUrl(), null);
    const shared = {
      sellerNodeId: seller.id().toString(),
      maxInFlight: 2,
      depositAtomic: '10000',
    };
    const a = await sessionRig({
      ...shared,
      buyerNodeId: left.id().toString(),
    });
    cleanup.defer(() => rm(a.root, { recursive: true, force: true }));
    cleanup.defer(a.dispose);
    const b = await sessionRig({
      ...shared,
      buyerNodeId: right.id().toString(),
      owner: a.owner,
      feePayer: a.terms.feePayer,
      mint: a.terms.mint,
      treasury: a.terms.treasury,
      authorizer: a.sellerOptions.authorizer,
    });
    cleanup.defer(() => rm(b.root, { recursive: true, force: true }));
    cleanup.defer(b.dispose);
    const rigs = new Map([a, b].map((f) => [f.terms.buyerNodeId, f]));
    const slots = new GenerationSlots(2);
    async function offer(f: Rig, index: number) {
      const o = await batchOfferFixture(
        f.terms,
        f.owner,
        f.now,
        shared.maxInFlight,
      );
      if (index)
        o.base.selection = { ...o.base.selection, modelId: 'qwen3-8b' };
      configureBlockEngine(o);
      o.live.index = index;
      o.live.reserve = observeControlReadiness(
        o.live.engine,
        f.now() + 60000,
        f.now,
        undefined,
        { perOffer: 2, slots },
      ).reserve;
      return o;
    }
    const x = await offer(a, 0);
    const y = await offer(b, 1);
    const host = await startSellerSessionHost({
      registry: {
        list: async () => [],
        permits: async (peer) => rigs.has(peer),
        backend: (peer) => {
          const f = rigs.get(peer)!;
          return {
            inspect: () => inspectBatchSession(f.sellerOptions.paths),
            create: async () => f.seller(),
          };
        },
        async dispose() {},
      },
      description: a.terms,
      owner: a.terms.owner,
      nodeId: shared.sellerNodeId,
      maxOperations: 4,
      blockWindow: 2,
      offers: () => [x.live, y.live],
      now: a.now,
      blockTargetTokens: 2,
    });
    cleanup.defer(host.close);
    const server = serveSellerTransport(
      [seller, secure.server],
      { free: undefined, batchSessions: host.service },
      {
        relayOnly: false,
        limits: {
          transport: TRANSPORT_LIMITS,
          maxFreeBuyers: 2,
          maxConcurrentRequests: 2,
        },
      },
    );
    cleanup.defer(server.close);
    const paths: TransportRoute[] = [];
    const options = async (f: Rig, o: typeof x) => ({
      terms: f.terms,
      buyer: f.buyer,
      meter: blockTestMeter,
      now: f.now,
      unresolved: async () => false,
      verify: async (quote: SignedOfferV2) => {
        const verified = await verifyOfferV2(quote, {
          nodeId: f.terms.sellerNodeId,
          owner: f.terms.owner,
          now: f.now(),
        });
        assert.equal(verified.buyerNodeId, f.terms.buyerNodeId);
        assert.equal(verified.blockWindow, shared.maxInFlight);
      },
      observe: f.sellerOptions.observe,
      openingQuote: await o.quote(0),
    });
    function track(buyer: ReturnType<typeof createBuyerBatchSession>) {
      cleanup.defer(async () => {
        await buyer.disconnect();
        await buyer.settled();
      });
      return buyer;
    }
    const one = await options(a, x);
    const first = track(
      createBuyerBatchSession({
        ...one,
        endpoint: left,
        destination: seller.addr(),
        transport: {
          beforeExecute: (_request, path) => paths.push(path.route),
        },
      }),
    );
    const other = track(
      createBuyerBatchSession({
        ...(await options(b, y)),
        endpoint: right,
        destination: seller.addr(),
      }),
    );
    const web = track(
      createBuyerBatchSession({
        ...one,
        endpoint: https,
        destination: secure.destination,
        transport: {
          beforeExecute: (_request, path) => paths.push(path.route),
        },
      }),
    );
    await first.execute(await x.quote(1), x.input, t.signal);
    const channel = a.buyer.snapshot().channelId;
    assert.ok(channel);
    first.releaseConnection();
    assert.equal((await web.status(t.signal)).channelId, channel);
    await other.execute(await y.quote(1), y.input, t.signal);
    assert.notEqual(b.buyer.snapshot().channelId, channel);
    const hold = batchDeferred<void>();
    const ready = batchDeferred<void>();
    const pending = web.execute(
      await x.quote(2),
      x.input,
      t.signal,
      async () => {
        ready.resolve();
        await hold.promise;
      },
    );
    try {
      await Promise.race([ready.promise, pending]);
      const duplicate = await within(
        left.connect(seller.addr(), [
          ...Buffer.from(SESSION_BLOCKS.windowAlpn),
        ]),
        30000,
      );
      await within(duplicate.closed(), 30000);
      assert.ok(duplicate.closeReason());
      assert.equal(
        (await other.execute(await y.quote(2), y.input, t.signal)).text,
        BLOCK_TEXT,
      );
      const pause = batchDeferred<void>();
      const next = batchDeferred<void>();
      const sibling = web.execute(
        await x.quote(3),
        x.input,
        t.signal,
        async () => {
          pause.resolve();
          await next.promise;
        },
      );
      try {
        await Promise.race([pause.promise, sibling]);
        assert.ok(slots.full);
        assert.equal(y.live.reserve(), undefined);
        const probe = parseBatchChannelRequest({
          version: BATCH_CHANNEL.version,
          requestId: '12'.repeat(16),
          method: BATCH_METHODS.PREPARE,
          params: { quote: await x.quote(4) },
        });
        await assert.rejects(
          host.service.exchange(
            probe,
            a.terms.buyerNodeId,
            t.signal,
            undefined,
            undefined,
            true,
          ),
          { code: SESSION_CODES.BUSY },
        );
        await assert.rejects(web.execute(await x.quote(4), x.input, t.signal), {
          code: SESSION_CODES.BUSY,
        });
        assert.equal(x.generations(), 3);
      } finally {
        next.resolve();
        await sibling;
      }
    } finally {
      hold.resolve();
      await pending;
    }
    assert.equal(y.generations(), 2);
    assert.equal(slots.full, false);
    assert.deepEqual(paths, [
      TRANSPORT_ROUTES.DIRECT,
      TRANSPORT_ROUTES.HTTPS,
      TRANSPORT_ROUTES.HTTPS,
    ]);
    assert.equal(a.buyer.snapshot().channelId, channel);
    web.releaseConnection();
    assert.deepEqual(a.calls, ['deposit']);
    assert.deepEqual(b.calls, ['deposit']);
    assert.equal((await first.close()).chargedAtomic, '240');
    assert.equal((await other.close()).chargedAtomic, '160');
  },
);
