import assert from 'node:assert/strict';
import test from 'node:test';

import { SOLANA_CHAINS } from '@gyblos/config/chain';
import {
  CONTROL_METHODS,
  PUBLIC_RECORD_KINDS,
} from '@gyblos/protocol/constants';
import type { PublicCatalogV2 } from '@gyblos/protocol/control-types';

import { offerControlFixture } from './support/seller-offer-control';

void test('the signed catalog and its quotes name the configured network', async () => {
  const network = SOLANA_CHAINS.mainnet.caip2;
  const run = await offerControlFixture(network);
  const { record } = run.records.current();
  assert.equal(record.kind, PUBLIC_RECORD_KINDS.CATALOG);
  const catalog = record as PublicCatalogV2;
  assert.ok(catalog.models.length > 0);
  for (const model of catalog.models)
    assert.equal(model.pricing.network, network);
  const quoted = await run.quote(run.a.live);
  assert.ok(
    quoted.result?.method === CONTROL_METHODS.OFFER,
    JSON.stringify(quoted),
  );
  assert.equal(quoted.result.offer.offer.network, network);
});
