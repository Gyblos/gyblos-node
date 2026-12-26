import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import { runMerchantHost } from '@gyblos/gateway/merchant-host';
import { createMerchantBuyer } from '@gyblos/gateway/merchant-runtime';
import {
  MERCHANT_PATHS,
  merchantServer,
} from '@gyblos/gateway/merchant-transport';

import { batchDeferred } from './support/batch-deferred';
import { asMap } from './support/gateway';
import {
  completion,
  merchantInput,
  offer,
} from './support/gateway-merchant-flow';
import { backends, managedRig, pair } from './support/gateway-merchant-runtime';

void test(
  'closing the merchant listener lets an admitted execution finish',
  { timeout: 10000 },
  async (t) => {
    const started = batchDeferred<void>();
    const release = batchDeferred<void>();
    const token = 'merchant-canary-'.repeat(3);
    const server = await merchantServer({ port: 0, token }, async (request) => {
      started.resolve();
      await release.promise;
      request.signal.throwIfAborted();
      return Response.json({ result: 'accepted' });
    });
    t.after(() => server.close());
    const pending = fetch(
      'http://127.0.0.1:' + server.port + MERCHANT_PATHS.EXECUTE,
      {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
        },
        body: '{}',
      },
    );
    await started.promise;
    const closing = server.close();
    assert.equal(server.close(), closing);
    release.resolve();
    const response = await pending;
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { result: 'accepted' });
    await closing;
  },
);

void test('isolated merchant hosts route bound calls only, separate secrets and reconcile on explicit close after restart', async (t) => {
  const rig = await managedRig();
  await rig.dispose();
  rig.time(Date.now());
  rig.terms.expiresAt = rig.now() + 3_600_000;
  const peers = await pair(rig);
  const origin = 'https://vendor.example.test';
  const merchantToken = 'merchant-canary-'.repeat(3);
  const workerToken = 'worker-canary-'.repeat(3);
  const engine = {
    endpoint: 'http://127.0.0.1:11434/v1/chat/completions',
    upstreamModel: 'vendor-model',
    apiKey: 'engine-canary',
  };
  const shared = {
    GATEWAY_MERCHANT_TOKEN: merchantToken,
    GATEWAY_MERCHANT_TERMS: JSON.stringify(rig.terms),
    GATEWAY_MERCHANT_OFFER: JSON.stringify(offer),
  };
  const buyer = {
    ...shared,
    GATEWAY_MERCHANT_ROLE: 'buyer',
    GATEWAY_MERCHANT_HOME: join(rig.root, 'buyer'),
    GATEWAY_MERCHANT_ORIGIN: origin,
    GATEWAY_TOKEN: workerToken,
    GATEWAY_ORIGIN: 'https://worker.example.test',
  };
  const seller = {
    ...shared,
    GATEWAY_MERCHANT_ROLE: 'seller',
    GATEWAY_MERCHANT_HOME: join(rig.root, 'seller'),
    GATEWAY_MERCHANT_PORT: '3201',
    GATEWAY_MERCHANT_ENGINE: JSON.stringify(engine),
  };
  const ready = batchDeferred<(request: Request) => Promise<Response>>();
  const requests: string[] = [];
  const controls: string[] = [];
  const dispatch: typeof fetch = async (resource, init) => {
    const request = new Request(resource, init);
    const url = new URL(request.url);
    const authorization = request.headers.get('authorization');
    if (url.origin === origin) {
      assert.equal(authorization, 'Bearer ' + merchantToken);
      controls.push(url.pathname);
      const handle = await ready.promise;
      return handle(request);
    }
    assert.equal(request.url, engine.endpoint);
    assert.equal(authorization, 'Bearer ' + engine.apiKey);
    const id = request.headers.get('x-request-id');
    const body: unknown = await request.json();
    assert.ok(id && record(body));
    assert.equal(body.model, engine.upstreamModel);
    requests.push(id);
    return completion(id, body.stream === true);
  };
  t.mock.method(globalThis, 'fetch', dispatch);
  const stop = new AbortController();
  const running = runMerchantHost(seller, [], stop.signal, {
    runtime: async () => ({
      ...peers.seller,
      journalPath: join(rig.root, 'seller.sqlite'),
    }),
    async listen(settings, handler) {
      assert.equal(settings.token, merchantToken);
      ready.resolve(handler);
      return { port: settings.port, async close() {} };
    },
  });
  const journalPath = join(rig.root, 'buyer.sqlite');
  try {
    await Promise.race([ready.promise, running]);
    const sellerId = rig.terms.sellerNodeId;
    const first = merchantInput(sellerId);
    const second = merchantInput(sellerId, true);
    await runMerchantHost(buyer, [], stop.signal, {
      runtime: async () => ({ ...peers.buyer, journalPath }),
      async bridge(settings, run, signal) {
        assert.equal(settings.token, workerToken);
        const invalid = await run('chat', { ...first, maxAtomic: '1' }, signal);
        assert.equal(invalid.status, 400);
        assert.deepEqual(rig.calls, []);
        assert.deepEqual(controls, []);
        const replies = await Promise.all([
          run('chat', first, signal),
          run('chat', second, signal),
        ]);
        const result = await asMap(replies[0]);
        assert.equal(result.lineId, first.requestId);
        const stream = await replies[1].text();
        assert.ok(stream.includes(second.requestId));
        assert.ok(stream.includes(String(result.batchId)));
        assert.ok(stream.endsWith('data: [DONE]\n\n'));
        const receipt = await asMap(
          await run(
            'receipt',
            { seller: sellerId, requestId: first.requestId },
            signal,
          ),
        );
        assert.equal(receipt.lineId, first.requestId);
      },
    });
    assert.deepEqual(
      new Set(requests),
      new Set([first.requestId, second.requestId]),
    );
    assert.equal(
      controls.filter((path) => path === MERCHANT_PATHS.APPROVE).length,
      1,
    );
    assert.deepEqual(rig.calls, ['deposit']);
    await runMerchantHost(buyer, ['close'], stop.signal, {
      runtime: async () => ({
        ...(await createMerchantBuyer({
          backend: backends(rig).buyer,
          terms: rig.terms,
          now: rig.now,
        })),
        journalPath,
      }),
      bridge: async () => assert.fail('settlement cannot register the bridge'),
    });
    assert.equal(controls.at(-1), MERCHANT_PATHS.CLOSE);
    assert.deepEqual(rig.calls, ['deposit', 'refund']);
    assert.equal(requests.length, 2);
  } finally {
    stop.abort();
    await running;
  }
});
