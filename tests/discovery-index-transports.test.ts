import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

import { DatabaseSync } from 'node:sqlite';

import {
  fetchModels,
  fetchSellers,
  type DiscoveryFetch,
} from '@gyblos/discovery-http';
import { createD1Storage } from '@gyblos/discovery-index/storage-d1';
import { SELLER_POLICY } from '@gyblos/protocol/constants';
import { sellerHttpsProof } from '@gyblos/protocol/https-route';
import { sellerPolicyProof } from '@gyblos/protocol/seller-policy';

import { createSqliteD1 } from './support/d1-sqlite';
import {
  eachStorage,
  expectError,
  HARNESS_KINDS,
  INDEX_ORIGIN,
  indexHarness,
  indexNode,
  memoryCache,
  MODEL,
  T0,
} from './support/discovery-index-fixture';

const origin = 'https://infer.example.com';
const query = 'model=' + MODEL + '&transport=https';
const policy = {
  maxConcurrentRequests: 4,
  offers: [{ maxConcurrentRequests: 2, acceptsGyblosCredits: true }],
};
function request(fetch: DiscoveryFetch) {
  return { baseUrl: INDEX_ORIGIN + '/v1', fetch, model: MODEL, now: () => T0 };
}

for (const kind of HARNESS_KINDS)
  void test(
    kind +
      ': signed seller policy and dual routes remain independent across cached discovery feeds',
    async (t) => {
      const harness = await indexHarness(kind, { cache: memoryCache().cache });
      if (!harness) return t.skip('node:sqlite unavailable');
      const { call, publish } = harness;
      const node = indexNode();
      const catalog = node.catalog(1);
      const presence = await node.presence(2, catalog);
      const proof = await sellerPolicyProof(catalog, policy, node.signer);
      const httpsProof = await sellerHttpsProof(
        presence,
        origin,
        node.signer,
        true,
      );
      assert.ok(proof && httpsProof);
      const headers = { [SELLER_POLICY.header]: proof };
      assert.equal((await publish(catalog, { headers })).status, 201);
      assert.equal((await publish(presence, { httpsProof })).status, 201);
      const options = request(async (url) => {
        const path = new URL(url);
        return call(path.pathname + path.search);
      });
      for (const flags of [{ auto: true }, { https: true }, {}]) {
        for (const includePolicy of [true, false]) {
          const page = await fetchSellers({
            ...options,
            ...flags,
            includePolicy,
          });
          assert.equal(page.dropped, 0);
          assert.equal(page.sellers.length, 1);
          const [row] = page.sellers;
          assert.deepEqual(row?.catalog, catalog.record);
          assert.deepEqual(row?.policy, includePolicy ? policy : undefined);
          assert.equal(
            row?.httpsOrigin,
            flags.auto || flags.https ? origin : undefined,
          );
        }
      }
    },
  );

void test('the HTTPS migration preserves populated policy and presence records without inventing a route', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const folder = new URL(
    '../apps/discovery-index/migrations/',
    import.meta.url,
  );
  const files = readdirSync(folder)
    .filter((file) => file.endsWith('.sql'))
    .sort();
  const before = files.indexOf('0016_seller_policy.sql');
  assert.ok(before >= 0);
  const apply = (file: string) =>
    db.exec(readFileSync(new URL(file, folder), 'utf8'));
  files.slice(0, before + 1).forEach(apply);
  db.exec(`INSERT INTO discovery_catalogs (node_id, owner, sequence, issued_at, expires_at, digest, signed_json, seller_policy)
    VALUES ('node', 'owner', 3, 1, 50, 'digest', 'catalog', 'policy');
    INSERT INTO discovery_presence (node_id, sequence, issued_at, expires_at, catalog_digest, signed_json, release_version, version_sequence)
    VALUES ('node', 4, 2, 40, 'digest', 'presence', 'version', 4)`);
  const migration = files[before + 1];
  assert.equal(migration, '0017_seller_https_routes.sql');
  apply(migration);
  assert.deepEqual(
    {
      ...db
        .prepare(
          `SELECT c.seller_policy, c.signed_json AS catalog, p.signed_json AS presence,
        p.sequence, p.release_version, p.version_sequence, p.https_proof, p.https_sequence
      FROM discovery_catalogs c JOIN discovery_presence p USING (node_id)`,
        )
        .get(),
    },
    {
      seller_policy: 'policy',
      catalog: 'catalog',
      presence: 'presence',
      sequence: 4,
      release_version: 'version',
      version_sequence: 4,
      https_proof: null,
      https_sequence: null,
    },
  );
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

eachStorage(
  'a renewal keeps the seller HTTPS route listed until the next presence replaces it',
  async ({ call, publish, sellers }) => {
    const node = indexNode();
    const online = async (sequence: number) => {
      const catalog = node.catalog(sequence);
      const presence = await node.presence(sequence + 1, catalog);
      const httpsProof = await sellerHttpsProof(presence, origin, node.signer);
      assert.ok(httpsProof);
      return { catalog, presence, httpsProof };
    };
    const routes = async () => ({
      https: (await sellers(query)).body.sellers,
      iroh: (await sellers('model=' + MODEL)).body.sellers,
      models: (await (await call('/v1/models?transport=https')).json()).models
        .length,
    });
    const first = await online(1);
    assert.equal((await publish(first.catalog)).status, 201);
    assert.equal((await publish(first.presence, first)).status, 201);
    const before = { https: [first], iroh: [], models: 1 };
    assert.deepEqual(await routes(), before);
    const next = await online(3);
    assert.equal((await publish(next.catalog)).status, 201);
    assert.deepEqual(await routes(), before);
    assert.equal((await publish(next.presence, next)).status, 201);
    assert.deepEqual(await routes(), { https: [next], iroh: [], models: 1 });
  },
);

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
        (await publish(presence, { httpsProof: route })).status,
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
    const route = (value: string) => ({ httpsProof: value });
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
    assert.equal((await harness.publish(presence, { httpsProof })).status, 201);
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
