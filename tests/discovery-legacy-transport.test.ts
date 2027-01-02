import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DISCOVERY_ERROR_CODES,
  fetchModels,
  fetchSellers,
  publishRecord,
  type DiscoveryFetch,
} from '@gyblos/discovery-http';
import { sellerHttpsProof } from '@gyblos/protocol/https-route';

import {
  INDEX_ORIGIN,
  indexNode,
  MODEL,
  T0,
} from './support/discovery-index-fixture';

const baseUrl = INDEX_ORIGIN + '/v1';
const badQuery = () =>
  Response.json({ error: 'INVALID_QUERY' }, { status: 400 });
const input = { baseUrl, model: MODEL, now: () => T0, auto: true };

void test('auto can still list signed Iroh sellers on an older index within the original deadline', async () => {
  const node = indexNode();
  const catalog = node.catalog(1);
  const presence = await node.presence(2, catalog);
  const requests: URL[] = [];
  const signals: (AbortSignal | null | undefined)[] = [];
  const fetch: DiscoveryFetch = async (url, init) => {
    const target = new URL(url);
    requests.push(target);
    signals.push(init.signal);
    if (target.searchParams.has('transport')) return badQuery();
    return target.pathname.endsWith('/sellers')
      ? Response.json({
          sellers: [{ catalog, presence }],
          next: null,
          generatedAt: T0,
        })
      : Response.json({ models: [{ id: MODEL, sellers: 1 }], generatedAt: T0 });
  };
  assert.deepEqual(await fetchModels({ ...input, fetch }), [MODEL]);
  const page = await fetchSellers({
    ...input,
    fetch,
    limit: 2,
    includePolicy: true,
  });
  assert.equal(page.sellers.length, 1);
  assert.equal(page.sellers[0]!.catalog.nodeId, node.nodeId);
  assert.equal(page.sellers[0]!.httpsOrigin, undefined);
  assert.equal(requests.length, 4);
  assert.equal(requests[3]!.searchParams.get('policy'), '1');
  for (const i of [0, 2]) {
    assert.ok(signals[i]);
    assert.equal(signals[i], signals[i + 1]);
    const current = requests[i]!;
    assert.equal(current.searchParams.get('transport'), 'auto');
    current.searchParams.delete('transport');
    assert.equal(current.href, requests[i + 1]!.href);
  }
});

void test('forced HTTPS, malformed evidence and other errors never cause a legacy read', async () => {
  for (const read of [fetchModels, fetchSellers]) {
    for (const [auto, response] of [
      [false, badQuery()],
      [true, Response.json({ error: 'OTHER' }, { status: 400 })],
      [
        true,
        Response.json({ error: 'INVALID_QUERY', more: true }, { status: 400 }),
      ],
      [true, Response.json({ error: 'INVALID_QUERY' }, { status: 503 })],
      [true, Response.json({})],
    ] as const) {
      let calls = 0;
      await assert.rejects(
        read({
          ...input,
          auto,
          https: !auto,
          fetch: async () => {
            calls++;
            return response;
          },
        }),
      );
      assert.equal(calls, 1);
    }
  }
});

void test('cancelling a legacy compatibility read also cancels its pending fetch', async () => {
  const controller = new AbortController();
  let calls = 0;
  const fetch: DiscoveryFetch = async (url, init) => {
    calls++;
    if (new URL(url).searchParams.has('transport')) return badQuery();
    controller.abort();
    assert.equal(init.signal?.aborted, true);
    return new Promise(() => {});
  };
  await assert.rejects(
    fetchModels({ ...input, signal: controller.signal, fetch }),
    { code: DISCOVERY_ERROR_CODES.CANCELLED },
  );
  assert.equal(calls, 2);
});

void test('an HTTPS presence cannot be silently accepted as Iroh by an old record parser', async () => {
  const node = indexNode();
  const record = await node.presence(2, node.catalog(1));
  const httpsProof = await sellerHttpsProof(
    record,
    'https://infer.example.com',
    node.signer,
  );
  assert.ok(httpsProof);
  let legacyAccepted = 0;
  let calls = 0;
  const fetch: DiscoveryFetch = async (_url, init) => {
    calls++;
    const body: unknown = JSON.parse(String(init.body));
    assert.ok(body && typeof body === 'object' && 'record' in body);
    if (Object.keys(body).length !== 1)
      return Response.json({ error: 'INVALID_RECORD' }, { status: 400 });
    legacyAccepted++;
    return Response.json({ ok: true }, { status: 201 });
  };
  await assert.rejects(publishRecord({ baseUrl, fetch, record, httpsProof }));
  assert.equal(legacyAccepted, 0);
  assert.equal(calls, 1);
});
