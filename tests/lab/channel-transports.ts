import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { connect, createSecureServer } from 'node:http2';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { LOCALHOST, TRANSPORT_LIMITS } from '@gyblos/config';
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
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';
import type { BatchEndpoint } from '@gyblos/transport-iroh/batch-client';
import {
  serveBatchChannelStream,
  type BatchChannelService,
} from '@gyblos/transport-iroh/batch-server';

import {
  BLOCK_TEXT,
  blockTestMeter,
  configureBlockEngine,
} from '../support/batch-block-product';
import { batchDeferred } from '../support/batch-deferred';
import { batchOfferFixture } from '../support/batch-iroh-offer';
import { sessionRig } from '../support/batch-session';
import { socketStream } from '../support/control-loopback';
import { endpoint } from '../support/native-fixture';
import { NATIVE_TEST_OPTIONS } from '../support/native-runtime';

type Rig = Awaited<ReturnType<typeof sessionRig>>;
async function secureLoopback(service: BatchChannelService, f: Rig) {
  const dir = await mkdtemp(join(tmpdir(), 'gyb-h2-'));
  const pem = join(dir, 'cert.pem');
  const file = join(dir, 'key.pem');
  const credentials = await (async () => {
    try {
      execFileSync(
        'openssl',
        [
          'req',
          '-new',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-days',
          '1',
          '-subj',
          '/CN=localhost',
          '-keyout',
          file,
          '-out',
          pem,
        ],
        { stdio: 'ignore' },
      );
      const cert = await readFile(pem);
      return { cert, ca: cert, key: await readFile(file) };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  })();
  const server = createSecureServer({
    ...credentials,
    requestCert: true,
    rejectUnauthorized: true,
  });
  server.on('stream', (stream) => {
    const ended = new AbortController();
    stream.once('close', () => ended.abort());
    void serveBatchChannelStream(
      socketStream(stream),
      service,
      f.terms.buyerNodeId,
      () => stream.destroy(),
      ended.signal,
      () => () => {},
      () => true,
      { blocks: true },
    ).then(
      () => stream.end(),
      () => stream.destroy(),
    );
  });
  server.listen(0, LOCALHOST);
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const client = connect('https://' + LOCALHOST + ':' + address.port, {
    ...credentials,
    servername: 'localhost',
  });
  await once(client, 'connect');
  const destination = {
    id: () => ({ toString: () => f.terms.sellerNodeId }),
    relayUrl: () => null,
  };
  const adapter: BatchEndpoint<typeof destination> = {
    id: () => ({ toString: () => f.terms.buyerNodeId }),
    async connect() {
      const closed = batchDeferred<void>();
      return {
        remoteId: destination.id,
        paths: () => [],
        closed: () => closed.promise,
        close: () => closed.resolve(),
        async openBi() {
          return socketStream(
            client.request({ ':method': 'POST' }, { endStream: false }),
          );
        },
      };
    },
  };
  return {
    endpoint: adapter,
    destination,
    close() {
      client.destroy();
      server.close();
    },
  };
}

void test(
  'C04 one seller counts two buyers and offers across native Iroh and HTTPS',
  { ...NATIVE_TEST_OPTIONS, timeout: 30000 },
  async (t) => {
    const seller = await endpoint(undefined, [SESSION_BLOCKS.windowAlpn]);
    const left = await endpoint(undefined, [SESSION_BLOCKS.windowAlpn]);
    const right = await endpoint(undefined, [SESSION_BLOCKS.windowAlpn]);
    const shared = {
      sellerNodeId: seller.id().toString(),
      maxInFlight: 2,
      depositAtomic: '10000',
    };
    const a = await sessionRig({
      ...shared,
      buyerNodeId: left.id().toString(),
    });
    const b = await sessionRig({
      ...shared,
      buyerNodeId: right.id().toString(),
      owner: a.owner,
      feePayer: a.terms.feePayer,
      mint: a.terms.mint,
      treasury: a.terms.treasury,
      authorizer: a.sellerOptions.authorizer,
    });
    const rigs = new Map([a, b].map((f) => [f.terms.buyerNodeId, f]));
    const slots = new GenerationSlots(2);
    async function offer(f: Rig, index: number) {
      const o = await batchOfferFixture(f.terms, f.owner, f.now);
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
    const server = serveSellerTransport(
      seller,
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
    const https = await secureLoopback(host.service, a);
    const options = async (f: Rig, o: typeof x) => ({
      terms: f.terms,
      buyer: f.buyer,
      meter: blockTestMeter,
      now: f.now,
      unresolved: async () => false,
      verify: async () => {},
      observe: f.sellerOptions.observe,
      openingQuote: await o.quote(0),
    });
    const one = await options(a, x);
    const first = createBuyerBatchSession({
      ...one,
      endpoint: left,
      destination: seller.addr(),
    });
    const other = createBuyerBatchSession({
      ...(await options(b, y)),
      endpoint: right,
      destination: seller.addr(),
    });
    const web = createBuyerBatchSession({
      ...one,
      endpoint: https.endpoint,
      destination: https.destination,
    });
    t.after(async () => {
      for (const buyer of [first, web, other]) {
        await buyer.disconnect();
        await buyer.settled();
      }
      https.close();
      await Promise.all([left.close(), right.close(), server.close()]);
      await host.close();
      await Promise.all([a.dispose(), b.dispose()]);
    });
    await first.execute(await x.quote(1), x.input, t.signal);
    await other.execute(await y.quote(1), y.input, t.signal);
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
      assert.equal(
        (await other.execute(await y.quote(2), y.input, t.signal)).text,
        BLOCK_TEXT,
      );
      const pause = batchDeferred<void>();
      const next = batchDeferred<void>();
      const sibling = first.execute(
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
    assert.deepEqual(a.calls, ['deposit']);
    assert.deepEqual(b.calls, ['deposit']);
    assert.equal((await first.close()).chargedAtomic, '240');
    assert.equal((await other.close()).chargedAtomic, '160');
  },
);
