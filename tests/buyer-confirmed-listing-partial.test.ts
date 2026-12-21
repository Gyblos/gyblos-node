import assert from 'node:assert/strict';
import test from 'node:test';

import { guardConfirmedListing } from '@gyblos/buyer/confirmed-listing';
import { indexCapture } from '@gyblos/buyer/index-capture';
import { UnpricedSellerError } from '@gyblos/buyer/listing-record';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import type { KnownSeller } from '@gyblos/core/seller-selection';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

const OWNER = 'owner-a';
const NODE = 'node-a';
const MODEL = 'model-a';

type Won = Parameters<ReturnType<typeof indexCapture>['winner']>[0];

function candidate(): Won {
  return {
    candidate: { nodeId: NODE },
    quote: {
      offer: {
        owner: OWNER,
        selection: { modelId: MODEL, variant: 'base', quantization: 'q4' },
      },
    },
  } as unknown as Won;
}

function known(sequence: number, input: string): KnownSeller {
  return {
    catalog: {
      nodeId: NODE,
      owner: OWNER,
      sequence,
      models: [
        {
          modelId: MODEL,
          variant: 'base',
          quantization: 'q4',
          contextTokens: 8192,
          pricing: { inputAtomicPerMtok: input, outputAtomicPerMtok: '200' },
        },
      ],
    },
    presence: null,
    withdrawal: null,
  } as unknown as KnownSeller;
}

void test('an automatic first paid question is refused when the index was read only in part, and records nothing', async () => {
  const recorded: unknown[] = [];
  const guard = {
    accept: false,
    pinned: false,
    read: async () => [],
    record: async (listing: unknown) => {
      recorded.push(listing);
    },
    held: new Map(),
  };
  const won = {
    nodeId: NODE,
    indexPartial: true,
    listed: [],
    quote: {
      offer: {
        owner: OWNER,
        selection: { modelId: MODEL, variant: 'base', quantization: 'q4' },
        model: { contextTokens: 8192 },
        prices: { inputAtomicPerMtok: '100', outputAtomicPerMtok: '200' },
      },
    },
  };
  await assert.rejects(
    guardConfirmedListing(guard, won),
    (error: unknown) =>
      error instanceof UnsentSellerChoiceError &&
      error.code === SESSION_CODES.UNVERIFIED,
  );
  assert.deepEqual(recorded, []);
});

void test('a selection that never reads the index is treated as a partial read', () => {
  assert.equal(
    indexCapture().winner(candidate(), undefined).indexPartial,
    true,
  );
});

void test('a complete index read clears the partial flag', () => {
  const indexed = indexCapture();
  indexed.indexRead(true);
  assert.equal(indexed.winner(candidate(), undefined).indexPartial, false);
});

void test('only the newest verified catalog of a seller supplies its listed prices', () => {
  const indexed = indexCapture();
  indexed.verified(known(2, '200'));
  indexed.verified(known(1, '1000'));
  indexed.indexRead(true);
  const won = indexed.winner(candidate(), undefined);
  assert.deepEqual(
    won.listed?.map((row) => row.inputAtomicPerMtok),
    ['200'],
  );
});

void test('an index read in part refuses a first paid question even when a listed row matches the quote, and records nothing', async () => {
  const recorded: unknown[] = [];
  const guard = {
    accept: false,
    pinned: false,
    read: async () => [],
    record: async (listing: unknown) => {
      recorded.push(listing);
    },
    held: new Map(),
  };
  const won = {
    nodeId: NODE,
    indexPartial: true,
    listed: [
      {
        owner: OWNER,
        nodeId: NODE,
        modelId: MODEL,
        variant: 'base',
        quantization: 'q4',
        contextTokens: 8192,
        inputAtomicPerMtok: '100',
        outputAtomicPerMtok: '200',
      },
    ],
    quote: {
      offer: {
        owner: OWNER,
        selection: { modelId: MODEL, variant: 'base', quantization: 'q4' },
        model: { contextTokens: 8192 },
        prices: { inputAtomicPerMtok: '100', outputAtomicPerMtok: '200' },
      },
    },
  };
  await assert.rejects(
    guardConfirmedListing(guard, won),
    (error: unknown) =>
      error instanceof UnsentSellerChoiceError &&
      error.code === SESSION_CODES.UNVERIFIED,
  );
  assert.deepEqual(recorded, []);
});

void test('an unpriced seller names an unconfigured index or a read that stopped early', () => {
  const detail = classifyPaidError(new UnpricedSellerError(NODE))?.detail ?? '';
  assert.match(detail, /none is configured/);
  assert.match(detail, /stopped before the last page/);
  assert.match(detail, /no complete discovery index/);
  assert.match(detail, /Choose another seller/);
});
