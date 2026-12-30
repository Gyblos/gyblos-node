import assert from 'node:assert/strict';

import { fetchSellers } from '@gyblos/discovery-http';
import { publishSellerRecord } from '@gyblos/node/publisher';
import {
  OFFER_PRICING_KINDS,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';

import {
  eachStorage,
  indexNode,
  MODEL,
} from './support/discovery-index-fixture';

const baseUrl = 'https://index.example/v1';
const models = [MODEL, 'sibling'];
const header = 'Gyblos-Seller-Policy';

eachStorage(
  'opt-in capacity and eligibility leave the complete signed catalog usable by older buyers',
  async ({ call, clock, dump, publish }) => {
    const node = indexNode();
    const catalog = node.catalog(1, { models });
    let proof: string | null = null;
    await publishSellerRecord(
      {
        baseUrl,
        record: catalog,
        fetch: async (url, init) => {
          assert.equal(init.body, JSON.stringify({ record: catalog }));
          proof = new Headers(init.headers).get(header);
          return call(new URL(url).pathname, init);
        },
      },
      {},
      node.signer,
      {
        requests: 16,
        perOffer: 1,
        offers: [...models].reverse().map((modelId) => ({
          kind: OFFER_PRICING_KINDS.PAID,
          modelId,
          reasoning: [REASONING_LEVELS.OFF],
          prices: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '1' },
          ...(modelId === MODEL && {
            maxConcurrentRequests: 16,
            promotionBudgetUsdMicros: 123456789,
          }),
        })),
        welcome: { nodes: models.map((id) => ({ node: node.nodeId, id })) },
      },
    );
    assert.ok(proof);
    assert.equal((await publish(await node.presence(2, catalog))).status, 201);
    const fetch = async (url: string) =>
      call(url.slice(new URL(url).origin.length));
    const now = () => clock.now;
    const expected = {
      maxConcurrentRequests: 16,
      offers: [
        { maxConcurrentRequests: 16, acceptsGyblosCredits: true },
        { maxConcurrentRequests: 1, acceptsGyblosCredits: false },
      ],
    };
    for (const model of models) {
      const query = { baseUrl, model, fetch, now };
      const updated = await fetchSellers({ ...query, includePolicy: true });
      assert.deepEqual(updated.sellers[0]?.policy, expected);
      assert.deepEqual(updated.sellers[0]?.catalog, catalog.record);
      const legacy = await fetchSellers(query);
      assert.equal(legacy.dropped, 0);
      assert.equal(legacy.sellers[0]?.policy, undefined);
      assert.deepEqual(legacy.sellers[0]?.catalog, catalog.record);
      const text = await (await call('/v1/sellers?model=' + model)).text();
      assert.doesNotMatch(
        text,
        /policy|acceptsGyblosCredits|maxConcurrentRequests/,
      );
    }
    assert.doesNotMatch(
      String(proof) + dump(),
      /promotionBudget|123456789|apiKeyEnv/,
    );
    const next = node.catalog(3, { models });
    await publish(next, { headers: { [header]: String(proof) } });
    await publish(await node.presence(4, next));
    const found = await fetchSellers({
      baseUrl,
      model: MODEL,
      fetch,
      now,
      includePolicy: true,
    });
    assert.deepEqual(found.sellers[0]?.catalog, next.record);
    assert.equal(found.sellers[0]?.policy, undefined);
  },
);

eachStorage(
  'bad or unavailable optional policy proofs never suppress a signed base listing',
  async ({ call, clock, publish }) => {
    const node = indexNode();
    const record = node.catalog(1, { models });
    await publishSellerRecord(
      {
        baseUrl,
        record,
        fetch: async (url, init) => {
          assert.equal(new Headers(init.headers).has(header), false);
          return call(new URL(url).pathname, init);
        },
      },
      {},
      async () => {
        throw new Error('private canary');
      },
      {
        requests: 2,
        perOffer: 2,
        offers: models.map((modelId) => ({
          modelId,
          kind: OFFER_PRICING_KINDS.PAID,
          reasoning: [REASONING_LEVELS.OFF],
          prices: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '1' },
        })),
      },
    );
    const presence = await node.presence(2, record);
    await publish(presence);
    const page = await fetchSellers({
      baseUrl,
      model: MODEL,
      now: () => clock.now,
      includePolicy: true,
      fetch: async () =>
        Response.json({
          sellers: [{ catalog: record, presence, policy: 'invalid' }],
          next: null,
          generatedAt: clock.now,
        }),
    });
    assert.equal(page.dropped, 0);
    assert.deepEqual(page.sellers[0]?.catalog, record.record);
    assert.equal(page.sellers[0]?.policy, undefined);
  },
);

eachStorage(
  'a future seller can declare a higher ceiling without changing an older buyer response',
  async ({ call, clock, publish }) => {
    const node = indexNode();
    const catalog = node.catalog(1, { models });
    const policy = {
      maxConcurrentRequests: 1024,
      offers: [
        { acceptsGyblosCredits: false, maxConcurrentRequests: 1024 },
        { acceptsGyblosCredits: false, maxConcurrentRequests: 1 },
      ],
    };
    const bytes = new TextEncoder().encode(
      'gyblos/seller-policy/v1\n' +
        JSON.stringify({ catalogSignature: catalog.signature, policy }),
    );
    const signature = await node.signer(bytes);
    const proof = signature.toString('hex') + ':' + JSON.stringify(policy);
    assert.equal(
      (await publish(catalog, { headers: { [header]: proof } })).status,
      201,
    );
    await publish(await node.presence(2, catalog));
    const query = {
      baseUrl,
      model: models[1]!,
      now: () => clock.now,
      fetch: async (url: string) => call(url.slice(new URL(url).origin.length)),
    };
    assert.deepEqual(
      (await fetchSellers(query)).sellers[0]?.catalog,
      catalog.record,
    );
    assert.deepEqual(
      (await fetchSellers({ ...query, includePolicy: true })).sellers[0]
        ?.policy,
      policy,
    );
  },
);
