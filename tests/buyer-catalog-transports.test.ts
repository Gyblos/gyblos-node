import assert from 'node:assert/strict';
import { test } from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { servedCatalog } from '@gyblos/buyer/known-routes';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { createCatalogSession } from '@gyblos/node/catalog-session';
import { sellerHttpsProof } from '@gyblos/protocol/https-route';
import { signPublicV2 } from '@gyblos/protocol/public-v2';

import { discoveryRun } from './support/buyer-discovery';
import { OPERATOR_TOKEN } from './support/buyer-http-auth';
import {
  DISCOVERY_NOW,
  discoverySeller,
  jsonResponse,
  sellersBody,
} from './support/discovery-fixture';

async function entry(modelId: string, https: boolean) {
  const fixture = await discoverySeller({ modelId });
  const listed = {
    ...fixture.catalog,
    models: fixture.catalog.models.map((model) => ({
      ...model,
      quantization: null,
      pricing: { ...model.pricing, outputAtomicPerMtok: '0' },
    })),
  };
  const catalog = await signPublicV2(listed, fixture.signer);
  const presence = await fixture.presenceFor(listed);
  return {
    catalog,
    presence,
    ...(https && {
      httpsProof: await sellerHttpsProof(
        presence,
        'https://infer.example.com',
        fixture.signer,
      ),
    }),
  };
}

async function index() {
  const entries = new Map([
    ['native', await entry('native', false)],
    ['web', await entry('web', true)],
    ['hidden', await entry('hidden', true)],
  ]);
  const requests: (string | null)[] = [];
  const read = async (url: string | URL) => {
    const { pathname, searchParams } = new URL(url);
    const transport = searchParams.get('transport');
    requests.push(transport);
    const ids =
      transport === 'auto'
        ? ['native', 'web']
        : transport === 'https'
          ? ['web']
          : ['native'];
    if (pathname.endsWith('/models'))
      return jsonResponse(200, {
        models: ids.map((id) => ({ id, sellers: 1 })),
        generatedAt: DISCOVERY_NOW,
        ...(transport && { transport }),
      });
    const model = searchParams.get('model') ?? '';
    const seller = entries.get(model);
    const allowed =
      ids.includes(model) || (model === 'hidden' && transport !== null);
    return jsonResponse(200, sellersBody(seller && allowed ? [seller] : []));
  };
  return { read, requests };
}

for (const [transport, expected] of [
  ['auto', ['native', 'web']],
  ['https', ['web']],
  ['iroh', ['native']],
] as const) {
  void test(`the buyer lists only ${transport} offers at /v1/models and uses the same feed for named lookups`, async (t) => {
    const { read, requests } = await index();
    const run = await discoveryRun(true);
    t.after(run.wire.close);
    const call = globalThis.fetch;
    t.mock.method(globalThis, 'fetch', read);
    t.mock.method(Date, 'now', () => DISCOVERY_NOW);
    const { catalogRoutes } = servedCatalog({
      ...run.config,
      sellers: [],
      catalogModels: true,
      discovery: { ...run.config.discovery, transport },
    });
    assert.ok(catalogRoutes);
    const { selection, maxTokens } = run.config.request;
    const host = await startFreeBuyerHttp(
      async () => assert.fail('listing invoked the engine'),
      { selection, maxTokens, catalogRoutes },
      { port: 0, token: OPERATOR_TOKEN },
    );
    t.after(() => host.close());
    const response = await call(new URL('/v1/models', host.url), {
      headers: { authorization: 'Bearer ' + OPERATOR_TOKEN },
    });
    assert.equal(response.status, 200);
    const body: { data: { id: string }[] } = await response.json();
    assert.deepEqual(body.data.map((item) => item.id).sort(), expected);
    await catalogRoutes.look?.(['hidden']);
    assert.equal(
      (await catalogRoutes.routes()).some((route) => route.id === 'hidden'),
      transport !== 'iroh',
    );
    assert.deepEqual(
      requests,
      Array(expected.length + 2).fill(transport === 'iroh' ? null : transport),
    );
  });
  void test(`desktop catalog browse and search use the ${transport} seller feed`, async (t) => {
    const { read, requests } = await index();
    const controller = new AbortController();
    t.after(() => controller.abort());
    const session = createCatalogSession(
      read,
      () => DISCOVERY_NOW,
      controller.signal,
      undefined,
      SOLANA_NETWORKS.DEVNET,
      transport,
    );
    const listed = await session.browse();
    assert.deepEqual(
      listed.models.map((model) => model.modelId).sort(),
      expected,
    );
    const search = await session.lookup('web');
    assert.equal(search.models.length, transport === 'iroh' ? 0 : 1);
    const reads = transport === 'iroh' ? 2 : 1;
    assert.deepEqual(
      requests,
      Array(expected.length + 1 + reads).fill(
        transport === 'iroh' ? null : transport,
      ),
    );
  });
}
