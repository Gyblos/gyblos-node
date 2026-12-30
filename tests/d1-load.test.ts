import assert from 'node:assert/strict';
import test from 'node:test';

import { PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';
import { sellerPolicyProof } from '@gyblos/protocol/seller-policy';

import {
  D1_LOAD_LABELS,
  D1_MAX_BOUND_PARAMETERS,
  measureD1Load,
  type D1LoadLabel,
  type D1LoadRow,
} from './support/d1-load';
import { completedAggregation } from './support/d1-load-collector';
import { productionIndex } from './support/d1-load-discovery';
import { measureD1Step } from './support/d1-load-log';
import { indexNode, MODEL } from './support/discovery-index-fixture';

type D1LoadCap = Omit<D1LoadRow, 'label'>;

const cap = (
  statements: number,
  roundTrips: number,
  batches: number,
  maxParams: number,
  scans: number,
): D1LoadCap => ({ statements, roundTrips, batches, maxParams, scans });

const CAPS: Record<D1LoadLabel, D1LoadCap> = {
  [D1_LOAD_LABELS.PUBLISH_CATALOG_1]: cap(11, 3, 1, 18, 3),
  [D1_LOAD_LABELS.PUBLISH_CATALOG_64]: cap(11, 3, 1, 68, 3),
  [D1_LOAD_LABELS.READ_NETWORK]: cap(7, 5, 2, 5, 7),
  [D1_LOAD_LABELS.READ_MODELS]: cap(1, 1, 0, 5, 1),
  [D1_LOAD_LABELS.READ_OFFER_HISTORY]: cap(2, 2, 0, 4, 1),
  [D1_LOAD_LABELS.READ_NETWORK_WINDOW]: cap(3, 3, 0, 14, 0),
  [D1_LOAD_LABELS.CRON_ROLLUP_HOURS]: cap(99, 4, 1, 14, 0),
  [D1_LOAD_LABELS.AGG_DAY_1]: cap(55, 9, 3, 6, 8),
  [D1_LOAD_LABELS.AGG_DAYS_31]: cap(1135, 39, 33, 6, 128),
  [D1_LOAD_LABELS.WINDOW_NETWORK_30]: cap(6, 1, 1, 2, 0),
  [D1_LOAD_LABELS.WINDOW_NETWORK_ALL]: cap(6, 1, 1, 2, 0),
  [D1_LOAD_LABELS.WINDOW_CHAIN_30]: cap(5, 1, 1, 9, 5),
};

let measured: Promise<D1LoadRow[] | null> | undefined;
const load = () => (measured ??= measureD1Load());

void test('every measured D1 operation stays within its statement, round-trip, batch, bound-parameter and scan caps', async (context) => {
  const rows = await load();
  if (!rows) {
    context.skip('node:sqlite unavailable');
    return;
  }
  assert.deepEqual(
    rows.map((row) => row.label),
    Object.values(D1_LOAD_LABELS),
  );
  for (const row of rows) {
    const cap = CAPS[row.label];
    assert.ok(row.statements <= cap.statements, `${row.label} statements`);
    assert.ok(row.roundTrips <= cap.roundTrips, `${row.label} round trips`);
    assert.ok(row.batches <= cap.batches, `${row.label} batches`);
    assert.ok(row.scans <= cap.scans, `${row.label} scans`);
    assert.ok(row.maxParams <= cap.maxParams, `${row.label} bound parameters`);
    assert.ok(row.maxParams <= D1_MAX_BOUND_PARAMETERS, row.label);
  }
});

void test('a catalog publish with the most models a record allows writes in one batch', async (context) => {
  const rows = await load();
  if (!rows) {
    context.skip('node:sqlite unavailable');
    return;
  }
  const wide = rows.find(
    (row) => row.label === D1_LOAD_LABELS.PUBLISH_CATALOG_64,
  )!;
  assert.equal(PUBLIC_RECORD_LIMITS.maxModels, 64);
  assert.equal(wide.batches, 1);
  assert.ok(wide.maxParams <= D1_MAX_BOUND_PARAMETERS);
});

void test('an aggregation run that left a day failed, pending or unscanned is not measured', () => {
  const complete = {
    days: ['2026-11-16'],
    failed: [],
    more: false,
    scanFailed: false,
    chain: { days: [], failed: [], more: false, scanFailed: false },
  };
  assert.doesNotThrow(() => completedAggregation(complete, 1));
  for (const incomplete of [
    { ...complete, days: [] },
    { ...complete, failed: ['2026-11-16'] },
    { ...complete, more: true },
    { ...complete, scanFailed: true },
    { ...complete, chain: { ...complete.chain, failed: ['2026-11-16'] } },
    { ...complete, chain: { ...complete.chain, more: true } },
    { ...complete, chain: { ...complete.chain, scanFailed: true } },
  ])
    assert.throws(() => completedAggregation(incomplete, 1));
});

for (const [label, count] of [
  [D1_LOAD_LABELS.PUBLISH_CATALOG_1, 1],
  [D1_LOAD_LABELS.PUBLISH_CATALOG_64, PUBLIC_RECORD_LIMITS.maxModels],
] as const)
  void test(`${label} binds a signed policy once and clears it on legacy republication`, async (context) => {
    const index = await productionIndex();
    if (!index) return context.skip('node:sqlite unavailable');
    const { database, admit, publish } = index;
    context.after(() => database.raw.close());
    await publish((await admit(indexNode())).catalog(1));
    const node = await admit(indexNode());
    const models = Array.from({ length: count }, (_, i) => MODEL + '-' + i);
    for (const sequence of [1, 3, 5]) {
      const catalog = node.catalog(sequence, { models });
      const policy =
        sequence === 5
          ? undefined
          : await sellerPolicyProof(
              catalog,
              {
                maxConcurrentRequests: sequence,
                offers: models.map(() => ({
                  maxConcurrentRequests: 1,
                  acceptsGyblosCredits: false,
                })),
              },
              node.signer,
            );
      if (sequence !== 5) assert.ok(policy);
      const row = await measureD1Step(label, database, () =>
        publish(catalog, policy),
      );
      const cap = CAPS[label];
      assert.ok(
        row.maxParams <= cap.maxParams,
        `${row.maxParams} > ${cap.maxParams}`,
      );
      if (policy)
        assert.equal(
          database.log
            .flatMap((statement) => statement.params)
            .filter((item) => item === policy).length,
          1,
        );
      const presence = await node.presence(sequence + 1, catalog);
      await publish(presence);
      const response = await index.call(
        '/v1/sellers?model=' + models[0] + '&policy=1',
      );
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), {
        sellers: [{ catalog, presence, ...(policy && { policy }) }],
        next: null,
        generatedAt: index.now,
      });
    }
  });
