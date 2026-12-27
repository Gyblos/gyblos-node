import assert from 'node:assert/strict';
import test from 'node:test';

import {
  medianOf,
  priceRows,
  weightedMedian,
  type PriceInputs,
} from './prices';
import type { ReferencePrice } from './reference-prices';

const NONE = new Set<string>();
const EXCLUDED_NODES = new Set(['node-gyblos']);
const EXCLUDED_WALLETS = new Set(['payer-gyblos']);
const EXCLUDED_SELLERS = new Set(['node-gyblos', 'node-login-excluded']);

const exclusions = {
  nodes: EXCLUDED_NODES,
  wallets: EXCLUDED_WALLETS,
  accounts: NONE,
  logins: NONE,
};

const matched: ReferencePrice = {
  modelId: 'llama-3.3-70b',
  status: 'matched',
  openRouterId: 'meta-llama/llama-3.3-70b-instruct',
  inputUsdPerMtok: '0.59',
  outputUsdPerMtok: '0.79',
  date: '2026-12-21',
  sourceUrl: 'https://openrouter.ai/meta-llama/llama-3.3-70b-instruct',
  basis: 'hugging-face-card',
};

const unmatched: ReferencePrice = {
  modelId: 'gemma-4-26b',
  status: 'no_exact_listing',
  date: '2026-12-21',
  sourceUrl: 'https://openrouter.ai/api/v1/models',
  reason: 'No listing with the same version.',
};

function payers(count: number, modelId: string, outputAtomic: string) {
  return Array.from({ length: count }, (_, index) => ({
    modelId,
    sellerNodeId: 'node-a',
    buyerNodeId: 'node-buyer',
    payer: `payer-${modelId}-${index}`,
    outputAtomic,
    receipts: 1,
  }));
}

function inputsWith(overrides: Partial<PriceInputs>): PriceInputs {
  return {
    listed: [],
    paid: [],
    references: [],
    exclusions,
    excludedSellers: EXCLUDED_SELLERS,
    ...overrides,
  };
}

void test('the median takes the middle value, or the rounded-down mean of the two middle values', () => {
  assert.equal(medianOf([]), null);
  assert.equal(medianOf([3n]), 3n);
  assert.equal(medianOf([5n, 1n, 3n]), 3n);
  assert.equal(medianOf([1n, 2n, 3n, 4n]), 2n);
});

void test('the weighted median counts each receipt once', () => {
  assert.equal(
    weightedMedian([
      { value: 1n, count: 2 },
      { value: 3n, count: 1 },
    ]),
    1n,
  );
  assert.equal(
    weightedMedian([
      { value: 1n, count: 1 },
      { value: 3n, count: 1 },
    ]),
    2n,
  );
  assert.equal(weightedMedian([]), null);
});

void test('listed prices are the catalog prices as stored, lowest and median, and exclude Gyblos-operated sellers', () => {
  const [row] = priceRows(
    inputsWith({
      listed: [
        { modelId: 'llama-3.3-70b', nodeId: 'node-a', outputAtomic: '1000000' },
        { modelId: 'llama-3.3-70b', nodeId: 'node-b', outputAtomic: '2000000' },
        { modelId: 'llama-3.3-70b', nodeId: 'node-gyblos', outputAtomic: '1' },
      ],
    }),
  );
  assert.equal(row?.modelId, 'llama-3.3-70b');
  assert.equal(row?.listings, 2);
  assert.equal(row?.listedLowest, 1_000_000n);
  assert.equal(row?.listedMedian, 1_500_000n);
});

void test('a seller excluded by a verified claim login is dropped from listings and paid groups', () => {
  const rows = priceRows(
    inputsWith({
      listed: [
        {
          modelId: 'llama-3.3-70b',
          nodeId: 'node-login-excluded',
          outputAtomic: '1',
        },
        { modelId: 'llama-3.3-70b', nodeId: 'node-a', outputAtomic: '1000000' },
      ],
      paid: [
        ...payers(4, 'llama-3.3-70b', '1000000'),
        {
          modelId: 'llama-3.3-70b',
          sellerNodeId: 'node-login-excluded',
          buyerNodeId: 'node-buyer',
          payer: 'payer-z',
          outputAtomic: '1000000',
          receipts: 1,
        },
      ],
    }),
  );
  assert.equal(rows[0]?.listings, 1);
  assert.equal(rows[0]?.listedLowest, 1_000_000n);
  assert.equal(rows[0]?.paidBuyers, 4);
});

void test('every well-formed model with an active paid offer gets a row, so the index decides the set', () => {
  const rows = priceRows(
    inputsWith({
      listed: [
        { modelId: 'kimi-k3', nodeId: 'node-a', outputAtomic: '1000000' },
        {
          modelId: 'future-model-x',
          nodeId: 'node-a',
          outputAtomic: '1000000',
        },
      ],
    }),
  );
  assert.deepEqual(
    rows.map((row) => row.modelId),
    ['future-model-x', 'kimi-k3'],
  );
});

void test('a model ID with control characters never reaches the output', () => {
  const rows = priceRows(
    inputsWith({
      listed: [
        {
          modelId: 'not-a-model\u001b[31m',
          nodeId: 'node-a',
          outputAtomic: '1000000',
        },
      ],
    }),
  );
  assert.deepEqual(rows, []);
});

void test('a node-ID-shaped or digit-only label never gets a row', () => {
  const rows = priceRows(
    inputsWith({
      listed: [
        {
          modelId: '0123456789abcdef'.repeat(4),
          nodeId: 'node-a',
          outputAtomic: '1000000',
        },
        { modelId: '99999999999', nodeId: 'node-a', outputAtomic: '1000000' },
      ],
    }),
  );
  assert.deepEqual(rows, []);
});

void test('a model with paid answers but no active paid offer gets no row', () => {
  const rows = priceRows(
    inputsWith({ paid: payers(5, 'llama-3.3-70b', '1000000') }),
  );
  assert.deepEqual(rows, []);
});

void test('paid medians are shown only at five or more distinct paying wallets', () => {
  const listed = [
    { modelId: 'llama-3.3-70b', nodeId: 'node-a', outputAtomic: '1000000' },
  ];
  const five = priceRows(
    inputsWith({ listed, paid: payers(5, 'llama-3.3-70b', '1000000') }),
  );
  assert.equal(five[0]?.paidBuyers, 5);
  assert.equal(five[0]?.paidMedian, 1_000_000n);

  const four = priceRows(
    inputsWith({ listed, paid: payers(4, 'llama-3.3-70b', '1000000') }),
  );
  assert.equal(four[0]?.paidBuyers, 4);
  assert.equal(four[0]?.paidMedian, null);
});

void test('paid groups from Gyblos-operated sellers or wallets do not count toward buyers', () => {
  const rows = priceRows(
    inputsWith({
      listed: [
        { modelId: 'llama-3.3-70b', nodeId: 'node-a', outputAtomic: '1000000' },
      ],
      paid: [
        ...payers(4, 'llama-3.3-70b', '1000000'),
        {
          modelId: 'llama-3.3-70b',
          sellerNodeId: 'node-gyblos',
          buyerNodeId: 'node-buyer',
          payer: 'payer-x',
          outputAtomic: '1000000',
          receipts: 1,
        },
        {
          modelId: 'llama-3.3-70b',
          sellerNodeId: 'node-a',
          buyerNodeId: 'node-buyer',
          payer: 'payer-gyblos',
          outputAtomic: '1000000',
          receipts: 1,
        },
        {
          modelId: 'llama-3.3-70b',
          sellerNodeId: 'node-a',
          buyerNodeId: 'node-gyblos',
          payer: 'payer-y',
          outputAtomic: '1000000',
          receipts: 1,
        },
      ],
    }),
  );
  assert.equal(rows[0]?.paidBuyers, 4);
  assert.equal(rows[0]?.paidMedian, null);
});

void test('a model with a matched reference carries it; an unmatched one carries no price', () => {
  const rows = priceRows(
    inputsWith({
      listed: [
        { modelId: 'llama-3.3-70b', nodeId: 'node-a', outputAtomic: '1000000' },
        { modelId: 'gemma-4-26b', nodeId: 'node-a', outputAtomic: '1000000' },
      ],
      references: [matched, unmatched],
    }),
  );
  const byModel = new Map(rows.map((row) => [row.modelId, row]));
  assert.deepEqual(byModel.get('llama-3.3-70b')?.reference, matched);
  assert.deepEqual(byModel.get('gemma-4-26b')?.reference, unmatched);
});

void test('a model with no reference entry has no reference and still gets a row', () => {
  const rows = priceRows(
    inputsWith({
      listed: [
        { modelId: 'kimi-k3', nodeId: 'node-a', outputAtomic: '1000000' },
      ],
    }),
  );
  assert.equal(rows[0]?.modelId, 'kimi-k3');
  assert.equal(rows[0]?.reference, null);
});
