import assert from 'node:assert/strict';
import test from 'node:test';

import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import { createSnapshotCache } from '@gyblos/buyer/selection-cache';
import {
  acceptControlQuote,
  createControlQuote,
} from '@gyblos/core/control-quotes';
import { CONTROL_CODES, EXECUTION_PROFILES } from '@gyblos/protocol/constants';
import { parseControlQuery } from '@gyblos/protocol/control-requests';
import { parseOfferV2, signOfferV2 } from '@gyblos/protocol/offer-v2';
import {
  catalogDigestV2,
  parsePublicV2,
  signPublicV2,
  verifyPublicV2,
} from '@gyblos/protocol/public-v2';

import { selectionFixture } from './support/buyer-selection';
import { controlFixture } from './support/control-fixture';
import { select, seller } from './support/seller-selection-fixture';

const base = EXECUTION_PROFILES.BASE;
const future = 'future-v2';

async function profiled(profiles: string[]) {
  const f = await controlFixture();
  const catalog = {
    ...f.catalog,
    models: f.catalog.models.map((m) => ({ ...m, profiles })),
  };
  f.context.catalog = await signPublicV2(catalog, f.nodeSigner);
  f.request.params.catalogDigest = await catalogDigestV2(catalog);
  return f;
}

void test('a future model preserves the complete signed catalog and the base listing', async () => {
  const f = await controlFixture();
  const first = f.catalog.models[0]!;
  const catalog = {
    ...f.catalog,
    models: [
      { ...first, profiles: [future, base] },
      { ...first, modelId: 'another-model', profiles: [future] },
    ],
  };
  const { catalog: _previous, ...trust } = f.trust();
  const signed = await signPublicV2(catalog, f.nodeSigner);
  const digest = await catalogDigestV2(catalog);
  assert.deepEqual(await verifyPublicV2(signed, trust), catalog);
  catalog.models[0]!.profiles.reverse();
  assert.notEqual(await catalogDigestV2(catalog), digest);
  await assert.rejects(verifyPublicV2({ ...signed, record: catalog }, trust), {
    code: CONTROL_CODES.SIGNATURE,
  });
  assert.equal(await catalogDigestV2(signed.record), digest);
});

void test('model profiles are bounded versioned names, with strict fields and dense unique arrays', async () => {
  const { catalog } = await controlFixture();
  const model = catalog.models[0]!;
  const invalid = [
    undefined,
    null,
    base,
    [],
    [base, base],
    [1],
    [''],
    ['BASE-v1'],
    ['base'],
    ['base-v0'],
    ['base-v01'],
    ['base-v1\n'],
    ['a'.repeat(46) + '-v1'],
    Array.from({ length: 9 }, (_, i) => 'p' + i + '-v1'),
    Array(1),
  ];
  for (const profiles of invalid)
    assert.throws(
      () => parsePublicV2({ ...catalog, models: [{ ...model, profiles }] }),
      { code: CONTROL_CODES.INVALID },
    );
  assert.throws(() =>
    parsePublicV2({
      ...catalog,
      models: [{ ...model, profiles: [base], arbitrary: 1 }],
    }),
  );
  assert.throws(() =>
    parsePublicV2({
      ...catalog,
      models: [
        {
          ...model,
          profiles: [base],
          pricing: { ...model.pricing, unknownRate: '0' },
        },
      ],
    }),
  );
});

void test('unsupported models cannot win ranking or a direct quote, even when pinned', async () => {
  const candidate = seller(1);
  candidate.catalog.models = candidate.catalog.models.map((m) => ({
    ...m,
    profiles: [future],
  }));
  assert.equal(select([candidate]).ok, false);
  assert.equal(
    select([candidate], { pinnedNodeId: candidate.catalog.nodeId }).ok,
    false,
  );
  const f = await profiled([future]);
  let signed = false;
  await assert.rejects(
    createControlQuote(f.request, f.context, async (bytes) => {
      signed = true;
      return f.ownerSigner(bytes);
    }),
    { code: CONTROL_CODES.MODEL },
  );
  assert.equal(signed, false);
});

void test('quotes require the exact advertised selection and never silently fall back', async () => {
  const f = await profiled([future, base]);
  const request = {
    ...f.request,
    params: { ...f.request.params, profile: base },
  };
  await assert.rejects(
    createControlQuote(f.request, f.context, f.ownerSigner),
    { code: CONTROL_CODES.POLICY },
  );
  const quote = await createControlQuote(request, f.context, f.ownerSigner);
  assert.equal(quote.offer.profile, base);
  await acceptControlQuote(quote, request, f.trust());
  const { profile: _removed, ...rest } = quote.offer;
  const wrong = await signOfferV2(rest, f.ownerSigner);
  await assert.rejects(acceptControlQuote(wrong, request, f.trust()), {
    code: CONTROL_CODES.POLICY,
  });
  for (const profile of [future, undefined, false, null]) {
    assert.throws(() =>
      parseControlQuery({ ...request, params: { ...request.params, profile } }),
    );
    assert.throws(() => parseOfferV2({ ...quote.offer, profile }));
  }
});

void test('absent profiles preserve the original query and quote shape and reject invented selections', async () => {
  const f = await controlFixture();
  const quote = await createControlQuote(f.request, f.context, f.ownerSigner);
  assert.equal(Object.hasOwn(quote.offer, 'profile'), false);
  await acceptControlQuote(quote, f.request, f.trust());
  const request = {
    ...f.request,
    params: { ...f.request.params, profile: base },
  };
  await assert.rejects(createControlQuote(request, f.context, f.ownerSigner), {
    code: CONTROL_CODES.POLICY,
  });
});

for (const free of [false, true]) {
  void test(
    'control client selects base from a mixed ' +
      (free ? 'free' : 'priced') +
      ' catalog over loopback',
    async (t) => {
      const f = await selectionFixture(free);
      t.after(() => f.wire.close());
      const model = f.catalog.models[0]!;
      f.context.catalog = await signPublicV2(
        {
          ...f.catalog,
          models: [
            { ...model, profiles: [future, base] },
            { ...model, modelId: 'another-model', profiles: [future] },
          ],
        },
        f.nodeSigner,
      );
      const quote = await f.client.requestOffer(f.request.params);
      assert.equal(quote.offer.profile, base);
      assert.equal(
        quote.offer.prices.inputAtomicPerMtok,
        model.pricing.inputAtomicPerMtok,
      );
      const queries = f.wire.queries;
      await assert.rejects(
        f.client.requestOffer({
          ...f.request.params,
          selection: {
            ...f.request.params.selection,
            modelId: 'another-model',
          },
        }),
        { code: CONTROL_CODES.MODEL },
      );
      assert.equal(f.wire.queries, queries);
    },
  );
}

void test('a pinned remembered seller is refreshed when a previously incompatible model becomes usable', async (context) => {
  const run = await selectionFixture(true);
  context.after(() => run.wire.close());
  const dependencies = {
    ...run.dependencies,
    snapshots: createSnapshotCache(),
    connect: async () => run.client,
  };
  const modelId = 'fresh-model';
  run.context.catalog = await signPublicV2(
    {
      ...run.catalog,
      models: [
        ...run.catalog.models,
        { ...run.catalog.models[0]!, modelId, profiles: [future] },
      ],
    },
    run.nodeSigner,
  );
  assert.equal(
    (await selectVerifiedBuyerQuote(run.config, dependencies)).ok,
    true,
  );
  const selection = { ...run.config.request.selection, modelId };
  const catalog = {
    ...run.catalog,
    sequence: 10,
    models: [...run.catalog.models, { ...run.catalog.models[0]!, modelId }],
  };
  run.context.catalog = await signPublicV2(catalog, run.nodeSigner);
  run.context.models = [
    ...run.context.models,
    { ...run.context.models[0]!, selection },
  ];
  const result = await selectVerifiedBuyerQuote(
    {
      ...run.config,
      pinnedNodeId: run.config.sellers[0]!.nodeId,
      request: { ...run.config.request, selection },
    },
    dependencies,
  );
  assert.equal(result.ok, true);
});

void test('legacy selection errors retain precedence over a stale digest for an absent model', async () => {
  const f = await controlFixture();
  const selection = { ...f.request.params.selection, modelId: 'unavailable' };
  const request = {
    ...f.request,
    params: { ...f.request.params, selection, catalogDigest: '0'.repeat(64) },
  };
  await assert.rejects(createControlQuote(request, f.context, f.ownerSigner), {
    code: CONTROL_CODES.MODEL,
  });
});
