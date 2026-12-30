import assert from 'node:assert/strict';
import test from 'node:test';

import {
  fetchModels,
  fetchSellers,
  publishRecord,
  type DiscoveryFetch,
} from '@gyblos/discovery-http';
import { createD1Storage } from '@gyblos/discovery-index/storage-d1';
import type { SignedPublicV2 } from '@gyblos/protocol/control-types';
import { sellerHttpsProof } from '@gyblos/protocol/https-route';
import { sellerPolicyProof } from '@gyblos/protocol/seller-policy';

import { createSqliteD1 } from './support/d1-sqlite';
import {
  eachStorage,
  expectError,
  INDEX_ORIGIN,
  indexHarness,
  indexNode,
  memoryCache,
  MODEL,
  T0,
  type IndexNode,
} from './support/discovery-index-fixture';

const origin = 'https://infer.example.com';
const baseUrl = INDEX_ORIGIN + '/v1';
const query = 'model=' + MODEL + '&transport=https';
async function proof(
  seller: IndexNode,
  record: SignedPublicV2,
  target = origin,
) {
  const bytes = Buffer.from(
    'gyblos/seller-https/v1\n' +
      JSON.stringify({ origin: target, presenceSignature: record.signature }),
  );
  return target + ':' + (await seller.signer(bytes)).toString('hex');
}
function request(fetch: DiscoveryFetch) {
  return { baseUrl, fetch, model: MODEL, now: () => T0 };
}

void test('auto and HTTPS verify the route and the credit policy independently on a dual seller', async () => {
  const seller = indexNode();
  const catalog = seller.catalog(1);
  const presence = await seller.presence(2, catalog);
  const httpsProof = await sellerHttpsProof(
    presence,
    origin,
    seller.signer,
    true,
  );
  const expected = {
    maxConcurrentRequests: 16,
    offers: [{ maxConcurrentRequests: 4, acceptsGyblosCredits: true }],
  };
  const policy = await sellerPolicyProof(catalog, expected, seller.signer);
  for (const mode of ['auto', 'https'] as const) {
    const row = { catalog, presence, httpsProof, policy };
    const options = request(async (url) => {
      const query = new URL(url).searchParams;
      assert.equal(query.get('transport'), mode);
      assert.equal(query.get('policy'), '1');
      return Response.json({
        sellers: [row, { ...row, httpsProof: 'invalid' }],
        next: null,
        generatedAt: T0,
      });
    });
    const page = await fetchSellers({
      ...options,
      [mode]: true,
      includePolicy: true,
    });
    assert.equal(page.dropped, 1);
    assert.equal(page.sellers[0]?.httpsOrigin, origin);
    assert.equal(page.sellers[0]?.irohAvailable, true);
    assert.deepEqual(page.sellers[0]?.policy, expected);
    const invalid = await fetchSellers({
      ...options,
      [mode]: true,
      includePolicy: true,
      fetch: async () =>
        Response.json({
          sellers: [{ ...row, policy: 'invalid' }],
          next: null,
          generatedAt: T0,
        }),
    });
    assert.equal(invalid.sellers[0]?.httpsOrigin, origin);
    assert.equal(invalid.sellers[0]?.policy, undefined);
  }
});

eachStorage(
  'a signed HTTPS presence is available only by opt-in and a new heartbeat replaces the route',
  async ({ call, publish, sellers }) => {
    const seller = indexNode();
    const catalog = seller.catalog(1);
    const presence = await seller.presence(2, catalog);
    const httpsProof = await proof(seller, presence);
    assert.equal((await publish(catalog)).status, 201);
    const options = request(async (url, init) => {
      const path = new URL(url);
      if (init.method === 'POST') {
        assert.equal(
          init.body,
          JSON.stringify({ record: presence, httpsProof }),
        );
      }
      return call(path.pathname + path.search, init);
    });
    await publishRecord({ ...options, record: presence, httpsProof });
    assert.deepEqual((await sellers()).body.sellers, []);
    assert.deepEqual((await sellers(query)).body.sellers, [
      { catalog, presence, httpsProof },
    ]);
    assert.deepEqual(await fetchModels(options), []);
    assert.deepEqual(await fetchModels({ ...options, https: true }), [MODEL]);
    assert.deepEqual((await fetchSellers(options)).sellers, []);
    const page = await fetchSellers({ ...options, https: true });
    assert.deepEqual(page.sellers, [
      {
        catalog: catalog.record,
        presence: presence.record,
        withdrawal: null,
        httpsOrigin: origin,
      },
    ]);
    assert.equal(page.dropped, 0);
    const current = await seller.presence(3, catalog);
    assert.equal((await publish(current)).status, 201);
    assert.deepEqual((await sellers(query)).body.sellers, []);
    assert.deepEqual((await sellers()).body.sellers, [
      { catalog, presence: current },
    ]);
    assert.deepEqual(await fetchModels(options), [MODEL]);
    assert.deepEqual(await fetchModels({ ...options, https: true }), []);
    assert.deepEqual((await fetchSellers(options)).sellers, [
      { catalog: catalog.record, presence: current.record, withdrawal: null },
    ]);
  },
);

eachStorage(
  'a forged or replayed route cannot publish a fallback or displace a live route',
  async ({ publish, sellers, call }) => {
    const seller = indexNode();
    const catalog = seller.catalog(1);
    const presence = await seller.presence(2, catalog);
    const next = await seller.presence(3, catalog);
    const httpsProof = await proof(seller, presence);
    const withProof = (value: string) => ({ httpsProof: value });
    assert.equal((await publish(catalog, withProof(httpsProof))).status, 400);
    await publish(catalog);
    assert.equal((await publish(presence, withProof(httpsProof))).status, 201);
    for (const invalid of [
      '',
      'bad',
      httpsProof,
      await proof(indexNode(), next),
      await proof(seller, next, origin + '/path'),
    ]) {
      const response = await publish(next, withProof(invalid));
      await expectError(response, 400, 'INVALID_SIGNATURE');
    }
    assert.deepEqual((await sellers(query)).body.sellers, [
      { catalog, presence, httpsProof },
    ]);
    const rotated = await proof(seller, next, 'https://other.example.com');
    const message = JSON.stringify({ record: next, httpsProof: rotated });
    for (const raw of [
      JSON.stringify({ record: next, httpsProof: null }),
      JSON.stringify({ httpsProof: rotated, record: next }),
      message.replace('{"record":', '{"httpsProof":"duplicate","record":'),
      message.replace('{"record":', '{"extra":false,"record":'),
    ]) {
      await expectError(await publish(next, { raw }), 400, 'INVALID_RECORD');
    }
    assert.equal((await publish(next, withProof(rotated))).status, 201);
    assert.deepEqual((await sellers(query)).body.sellers, [
      { catalog, presence: next, httpsProof: rotated },
    ]);
    for (const path of [
      '/v1/network',
      '/v1/versions',
      '/v1/models',
      '/v1/models?transport=https',
      '/v1/models/catalog',
    ])
      assert.doesNotMatch(await (await call(path)).text(), /example\.com/i);
    await publish(await seller.withdrawal(4, catalog));
    assert.deepEqual((await sellers(query)).body.sellers, []);
  },
);

void test('HTTPS lookups recheck both signed records and the route even when an index ignores the query', async () => {
  const seller = indexNode();
  const catalog = seller.catalog(1);
  const presence = await seller.presence(2, catalog);
  const httpsProof = await proof(seller, presence);
  const row = { catalog, presence, httpsProof };
  const options = request(async (url) => {
    assert.equal(new URL(url).searchParams.get('transport'), 'https');
    return Response.json({
      sellers: [
        { catalog, presence },
        { ...row, httpsProof: 123 },
        { ...row, httpsProof: httpsProof.replace('infer', 'other') },
        { ...row, presence: await seller.presence(3, catalog) },
        { ...row, catalog: indexNode().catalog(1) },
        {
          ...row,
          presence: {
            ...presence,
            record: { ...presence.record, sequence: 8 },
          },
        },
        { ...row, httpsOrigin: origin },
        row,
      ],
      next: null,
      generatedAt: T0,
    });
  });
  const page = await fetchSellers({ ...options, https: true });
  assert.equal(page.dropped, 7);
  assert.equal(page.sellers[0]?.httpsOrigin, origin);
  const stale = await fetchSellers({
    ...options,
    https: true,
    lastSequence: () => 2,
  });
  assert.equal(stale.sellers.length, 0);
  const expired = await fetchSellers({
    ...options,
    https: true,
    now: () => T0 + 90_000,
  });
  assert.equal(expired.sellers.length, 0);
  const old = request(async () =>
    Response.json({ models: [{ id: MODEL, sellers: 1 }], generatedAt: T0 }),
  );
  await assert.rejects(fetchModels({ ...old, https: true }));
  const mixed = request(async () =>
    Response.json({ sellers: [row], next: null, generatedAt: T0 }),
  );
  assert.equal((await fetchSellers(mixed)).sellers.length, 0);
});

void test('seller and model caches fence HTTPS from default queries, even with normalized parameters', async () => {
  const { cache, puts } = memoryCache();
  const index = await indexHarness('memory', { cache });
  assert.ok(index);
  for (const path of ['/v1/models?', '/v1/sellers?model=' + MODEL + '&']) {
    for (const suffix of [
      '',
      'transport=https',
      'transport=%68ttps',
      'transport=auto',
      'transport=%61uto',
    ])
      assert.equal((await index.call(path + suffix)).status, 200);
    for (const suffix of [
      'transport=',
      'transport=http',
      'transport=HTTPS',
      'transport=https&transport=https',
      'transport=auto&transport=https',
    ])
      assert.equal((await index.call(path + suffix)).status, 400);
  }
  assert.equal(new Set(puts).size, 6);
  assert.equal(puts.length, 6);
  assert.equal(
    (await index.call('/v1/models/catalog?transport=https')).status,
    400,
  );
  assert.equal(
    puts.filter(
      (url) =>
        url.endsWith('&transport=https') || url.endsWith('?transport=https'),
    ).length,
    2,
  );
});

eachStorage(
  'transport filtering happens before pagination and model aggregation',
  async ({ publish, sellers, call, clock }) => {
    const nodes = Array.from({ length: 5 }, () => indexNode()).sort((a, b) =>
      a.nodeId.localeCompare(b.nodeId),
    );
    for (const [i, node] of nodes.entries()) {
      const catalog = node.catalog(1);
      const presence = await node.presence(2, catalog);
      await publish(catalog);
      await publish(
        presence,
        i % 2 ? { httpsProof: await proof(node, presence) } : {},
      );
    }
    for (const https of [true, false]) {
      const target = https
        ? nodes.filter((_, i) => i % 2)
        : nodes.filter((_, i) => !(i % 2));
      const suffix = https ? '&transport=https' : '';
      const response = await call(
        '/v1/models' + (https ? '?transport=https' : ''),
      );
      assert.deepEqual(await response.json(), {
        models: [{ id: MODEL, sellers: target.length }],
        generatedAt: clock.now,
        ...(https && { transport: 'https' }),
      });
      let cursor = '';
      for (const [i, node] of target.entries()) {
        const { body } = await sellers(
          'model=' + MODEL + '&limit=1' + suffix + cursor,
        );
        assert.equal(body.sellers.length, 1);
        assert.equal(body.sellers[0].catalog.record.nodeId, node.nodeId);
        assert.equal(Object.hasOwn(body.sellers[0], 'httpsProof'), https);
        assert.equal(body.next, i + 1 < target.length ? node.nodeId : null);
        cursor = '&cursor=' + node.nodeId;
      }
    }
    clock.now += 90_000;
    assert.deepEqual((await sellers(query)).body.sellers, []);
  },
);

void test('an older worker replacing a D1 presence cannot republish a stale HTTPS route', async (context) => {
  const database = await createSqliteD1();
  if (!database) return context.skip('node:sqlite unavailable');
  context.after(() => database.raw.close());
  const harness = await indexHarness('memory', {
    storage: createD1Storage(database),
  });
  assert.ok(harness);
  const seller = indexNode();
  const catalog = seller.catalog(1);
  const presence = await seller.presence(2, catalog);
  await harness.publish(catalog);
  await harness.publish(presence, {
    httpsProof: await proof(seller, presence),
  });
  assert.equal((await harness.sellers(query)).body.sellers.length, 1);
  const next = await seller.presence(3, catalog);
  database.raw
    .prepare(
      'UPDATE discovery_presence SET sequence=?,signed_json=? WHERE node_id=?',
    )
    .run(next.record.sequence, JSON.stringify(next), seller.nodeId);
  assert.deepEqual((await harness.sellers(query)).body.sellers, []);
  assert.deepEqual(
    (await harness.sellers('model=' + MODEL + '&transport=auto')).body.sellers,
    [{ catalog, presence: next }],
  );
  assert.deepEqual((await harness.sellers()).body.sellers, [
    { catalog, presence: next },
  ]);
  assert.deepEqual(
    (await (await harness.call('/v1/models?transport=https')).json()).models,
    [],
  );
});
