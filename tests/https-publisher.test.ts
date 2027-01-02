import assert from 'node:assert/strict';
import { test } from 'node:test';

import { publishSellerRecord } from '@gyblos/node/publisher';
import { verifiedSellerHttpsOrigin } from '@gyblos/protocol/https-route';

import { INDEX_ORIGIN, indexNode } from './support/discovery-index-fixture';
import { HTTPS_TEST_ORIGIN } from './support/https-peer';

void test('only the opted-in presence carries the signed route and the v2 record is unchanged', async () => {
  const seller = indexNode();
  const catalog = seller.catalog(1);
  const presence = await seller.presence(2, catalog);
  for (const [record, origin] of [
    [catalog, HTTPS_TEST_ORIGIN],
    [presence, undefined],
    [presence, HTTPS_TEST_ORIGIN],
  ] as const) {
    let proof: unknown;
    await publishSellerRecord(
      {
        baseUrl: INDEX_ORIGIN + '/v1',
        record,
        fetch: async (_url, init) => {
          const body: unknown = JSON.parse(String(init.body));
          assert.ok(body && typeof body === 'object');
          proof = 'httpsProof' in body ? body.httpsProof : undefined;
          assert.equal(
            init.body,
            JSON.stringify({ record, httpsProof: proof }),
          );
          return Response.json({ ok: true }, { status: 201 });
        },
      },
      {},
      seller.signer,
      undefined,
      origin,
    );
    if (record === presence && origin) {
      assert.equal(
        await verifiedSellerHttpsOrigin(presence, proof),
        HTTPS_TEST_ORIGIN,
      );
    } else assert.equal(proof, undefined);
  }
});

void test('a failed HTTPS route signature never publishes the seller as an Iroh provider', async () => {
  const seller = indexNode();
  const record = await seller.presence(2, seller.catalog(1));
  let sent = false;
  await assert.rejects(
    publishSellerRecord(
      {
        baseUrl: INDEX_ORIGIN + '/v1',
        record,
        fetch: async () => {
          sent = true;
          return Response.json({ ok: true }, { status: 201 });
        },
      },
      {},
      async () => {
        throw Error('synthetic signing failure');
      },
      undefined,
      HTTPS_TEST_ORIGIN,
    ),
  );
  assert.equal(sent, false);
});
