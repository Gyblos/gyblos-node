import assert from 'node:assert/strict';
import test from 'node:test';

import {
  fetchModels,
  fetchSellers,
  type DiscoveryFetch,
} from '@gyblos/discovery-http';
import { createD1Storage } from '@gyblos/discovery-index/storage-d1';
import { sellerHttpsProof } from '@gyblos/protocol/https-route';

import { createSqliteD1 } from './support/d1-sqlite';
import {
  eachStorage,
  expectError,
  INDEX_ORIGIN,
  indexHarness,
  indexNode,
  MODEL,
  T0,
} from './support/discovery-index-fixture';

const origin = 'https://infer.example.com';
const header = 'x-gyblos-https-proof';
const query = 'model=' + MODEL + '&transport=https';
function request(fetch: DiscoveryFetch) {
  return { baseUrl: INDEX_ORIGIN + '/v1', fetch, model: MODEL, now: () => T0 };
}

eachStorage(
  'auto lists each eligible node once and compatible views paginate dual sellers without changing v2',
  async ({ call, publish, sellers, clock }) => {
    const nodes = Array.from({ length: 3 }, () => indexNode()).sort((a, b) =>
      a.nodeId.localeCompare(b.nodeId),
    );
    const [iroh, dual, https] = nodes;
    assert.ok(iroh && dual && https);
    for (const node of nodes) {
      const catalog = node.catalog(1);
      const presence = await node.presence(2, catalog);
      const route = await sellerHttpsProof(
        presence,
        node === iroh ? undefined : origin,
        node.signer,
        node === dual,
      );
      assert.equal((await publish(catalog)).status, 201);
      assert.equal(
        (await publish(presence, { headers: route ? { [header]: route } : {} }))
          .status,
        201,
      );
    }
    const paths: string[] = [];
    const options = request(async (url) => {
      const path = new URL(url);
      paths.push(path.searchParams.get('transport') ?? '');
      return call(path.pathname + path.search);
    });
    for (const [transport, target, flags] of [
      ['', [iroh, dual], {}],
      ['https', [dual, https], { https: true }],
      ['auto', nodes, { auto: true }],
    ] as const) {
      paths.length = 0;
      const page = await fetchSellers({ ...options, ...flags });
      assert.deepEqual(
        page.sellers.map((row) => row.catalog.nodeId),
        target.map((node) => node.nodeId),
      );
      assert.equal(page.dropped, 0);
      assert.deepEqual(await fetchModels({ ...options, ...flags }), [MODEL]);
      assert.deepEqual(paths, [transport, transport]);
      const suffix = transport ? '?transport=' + transport : '';
      const models = await (await call('/v1/models' + suffix)).json();
      assert.deepEqual(models, {
        models: [{ id: MODEL, sellers: target.length }],
        generatedAt: clock.now,
        ...(transport && { transport }),
      });
      let cursor = '';
      for (const [index, node] of target.entries()) {
        const { body } = await sellers(
          'model=' +
            MODEL +
            '&limit=1' +
            (transport ? '&transport=' + transport : '') +
            cursor,
        );
        const row = page.sellers[index]!;
        assert.equal(body.sellers[0].catalog.record.nodeId, node.nodeId);
        assert.equal(
          body.next,
          index + 1 === target.length ? null : node.nodeId,
        );
        const proofExpected: boolean = !!transport && node !== iroh;
        assert.deepEqual(
          Object.keys(body.sellers[0]).sort(),
          proofExpected
            ? ['catalog', 'httpsProof', 'presence']
            : ['catalog', 'presence'],
        );
        assert.equal(row.httpsOrigin, proofExpected ? origin : undefined);
        assert.equal(
          row.irohAvailable,
          proofExpected && node === dual ? true : undefined,
        );
        cursor = '&cursor=' + node.nodeId;
      }
    }
    clock.now += 90_000;
    assert.deepEqual(
      (await fetchSellers({ ...options, auto: true })).sellers,
      [],
    );
    assert.deepEqual(await fetchModels({ ...options, auto: true }), []);
  },
);

eachStorage(
  'a dual proof cannot change modes by replay or survive a newer HTTPS-only presence',
  async ({ publish, sellers }) => {
    const node = indexNode();
    const catalog = node.catalog(1);
    const presence = await node.presence(2, catalog);
    const dual = await sellerHttpsProof(presence, origin, node.signer, true);
    assert.ok(dual);
    await publish(catalog);
    const route = (value: string) => ({ headers: { [header]: value } });
    await expectError(
      await publish(presence, route(dual.replace('both:', ''))),
      400,
      'INVALID_SIGNATURE',
    );
    assert.equal((await publish(presence, route(dual))).status, 201);
    const next = await node.presence(3, catalog);
    await expectError(
      await publish(next, route(dual)),
      400,
      'INVALID_SIGNATURE',
    );
    assert.deepEqual((await sellers()).body.sellers, [{ catalog, presence }]);
    const httpsProof = await sellerHttpsProof(next, origin, node.signer);
    assert.ok(httpsProof);
    assert.equal((await publish(next, route(httpsProof))).status, 201);
    assert.deepEqual((await sellers()).body.sellers, []);
    assert.deepEqual((await sellers(query)).body.sellers, [
      { catalog, presence: next, httpsProof },
    ]);
    await publish(await node.withdrawal(4, catalog));
    assert.deepEqual(
      (await sellers('model=' + MODEL + '&transport=auto')).body.sellers,
      [],
    );
  },
);

void test('auto rejects invalid route data, enforces replay and expiry, and deduplicates matching identities', async () => {
  const node = indexNode();
  const catalog = node.catalog(1);
  const presence = await node.presence(2, catalog);
  const next = await node.presence(3, catalog);
  const httpsProof = await sellerHttpsProof(next, origin, node.signer, true);
  assert.ok(httpsProof);
  const dual = { catalog, presence: next, httpsProof };
  const options = request(async () =>
    Response.json({
      sellers: [
        { catalog, presence },
        { ...dual, httpsProof: null },
        { ...dual, httpsProof: httpsProof.replace('both:', '') },
        { ...dual, irohAvailable: true },
        { ...dual, presence },
        dual,
      ],
      generatedAt: T0,
      next: null,
    }),
  );
  const page = await fetchSellers({ ...options, auto: true });
  assert.equal(page.dropped, 5);
  assert.deepEqual(page.sellers, [
    {
      catalog: catalog.record,
      presence: next.record,
      withdrawal: null,
      httpsOrigin: origin,
      irohAvailable: true,
    },
  ]);
  for (const extra of [{ lastSequence: () => 3 }, { now: () => T0 + 90_000 }]) {
    const expired = await fetchSellers({ ...options, auto: true, ...extra });
    assert.equal(expired.dropped, 6);
    assert.deepEqual(expired.sellers, []);
  }
  for (const fetchPage of [fetchModels, fetchSellers])
    await assert.rejects(fetchPage({ ...options, auto: true, https: true }), {
      code: 'DISCOVERY_INVALID_INPUT',
    });
  const old = request(async () =>
    Response.json({ models: [], generatedAt: T0, transport: 'https' }),
  );
  await assert.rejects(fetchModels({ ...old, auto: true }), {
    code: 'DISCOVERY_MALFORMED_RESPONSE',
  });
});

void test('D1 exposes dual presence to older Iroh readers and invalidates both kinds of proof on legacy writes', async (context) => {
  const database = await createSqliteD1();
  if (!database) return context.skip('node:sqlite unavailable');
  context.after(() => database.raw.close());
  const harness = await indexHarness('memory', {
    storage: createD1Storage(database),
  });
  assert.ok(harness);
  const node = indexNode();
  const catalog = node.catalog(1);
  await harness.publish(catalog);
  for (const dual of [false, true]) {
    const sequence = dual ? 4 : 2;
    const presence = await node.presence(sequence, catalog);
    const httpsProof = await sellerHttpsProof(
      presence,
      origin,
      node.signer,
      dual,
    );
    assert.ok(httpsProof);
    assert.equal(
      (await harness.publish(presence, { headers: { [header]: httpsProof } }))
        .status,
      201,
    );
    const olderCount: number = database.raw
      .prepare(
        'SELECT node_id FROM discovery_presence WHERE https_sequence IS NULL OR https_sequence != sequence',
      )
      .all().length;
    assert.equal(olderCount, dual ? 1 : 0);
    assert.deepEqual((await harness.sellers(query)).body.sellers, [
      { catalog, presence, httpsProof },
    ]);
    const next = await node.presence(sequence + 1, catalog);
    database.raw
      .prepare(
        'UPDATE discovery_presence SET sequence=?,signed_json=? WHERE node_id=?',
      )
      .run(next.record.sequence, JSON.stringify(next), node.nodeId);
    assert.deepEqual((await harness.sellers(query)).body.sellers, []);
    assert.deepEqual(
      (await harness.sellers('model=' + MODEL + '&transport=auto')).body
        .sellers,
      [{ catalog, presence: next }],
    );
  }
});
