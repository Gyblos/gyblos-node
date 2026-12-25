// Verifies authenticated static selection and signed quote decisions over real loopback streams.
// Every authorization is synthetic; no payment adapter or real role data is used.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BUYER_SELECTION_CODES,
  SELLER_FAILURE_PHASES,
} from '@gyblos/buyer/constants';
import { SellerRefusal } from '@gyblos/buyer/control';
import {
  selectVerifiedBuyerQuote,
  verifiedSnapshots,
} from '@gyblos/buyer/selection';
import { createSnapshotCache } from '@gyblos/buyer/selection-cache';
import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import type { SellerFailure } from '@gyblos/buyer/seller-failures';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import {
  CONTROL_CODES,
  CONTROL_METERING_MODES,
  MODEL_IDS,
  PUBLIC_RECORD_KINDS,
  REASONING_LEVELS,
  type ControlMeteringMode,
} from '@gyblos/protocol/constants';
import { catalogDigestV2, signPublicV2 } from '@gyblos/protocol/public-v2';

import { selectionFixture } from './support/buyer-selection';

void test('pinned seller cooldown is returned with cooldownUntil for the UI', async () => {
  const run = await selectionFixture();
  try {
    const cooldownUntil = run.context.now() + 5000;
    run.dependencies.stats.set(run.catalog.nodeId, {
      successes: 1,
      failures: 1,
      latencyMs: 10,
      waitAccuracy: null,
      cooldownUntil,
      quotedWaitMs: null,
      observedWaitMs: null,
    });
    assert.deepEqual(
      await selectVerifiedBuyerQuote(
        { ...run.config, pinnedNodeId: run.catalog.nodeId },
        run.dependencies,
      ),
      {
        ok: false,
        code: SELLER_SELECTION_CODES.PINNED_IN_COOLDOWN,
        cooldownUntil,
      },
    );
    assert.equal(run.wire.queries, 2);
  } finally {
    await run.wire.close();
  }
});
void test('withdrawal must reference the exact verified catalog before selection', async () => {
  const run = await selectionFixture();
  try {
    const withdrawal = await signPublicV2(
      {
        schemaVersion: run.catalog.schemaVersion,
        kind: PUBLIC_RECORD_KINDS.WITHDRAWAL,
        owner: run.catalog.owner,
        nodeId: run.catalog.nodeId,
        sequence: 10,
        issuedAt: run.context.now(),
        expiresAt: run.context.now() + 10000,
        catalogDigest: 'f'.repeat(64),
      },
      run.nodeSigner,
    );
    run.config.sellers[0]!.withdrawal = withdrawal;
    assert.equal(
      (await selectVerifiedBuyerQuote(run.config, run.dependencies)).ok,
      false,
    );
    assert.equal(run.wire.queries, 2);
  } finally {
    await run.wire.close();
  }
});
void test('valid withdrawal tombstones the catalog; invalid static config is rejected', async () => {
  const run = await selectionFixture();
  try {
    run.config.sellers[0]!.withdrawal = await signPublicV2(
      {
        schemaVersion: run.catalog.schemaVersion,
        kind: PUBLIC_RECORD_KINDS.WITHDRAWAL,
        owner: run.catalog.owner,
        nodeId: run.catalog.nodeId,
        sequence: 10,
        issuedAt: run.context.now(),
        expiresAt: run.context.now() + 10000,
        catalogDigest: await catalogDigestV2(run.catalog),
      },
      run.nodeSigner,
    );
    assert.equal(
      (await selectVerifiedBuyerQuote(run.config, run.dependencies)).ok,
      false,
    );
    assert.throws(
      () => parseBuyerSelectionConfig({ ...run.config, unknown: true }),
      { code: BUYER_SELECTION_CODES.INVALID },
    );
    assert.deepEqual(parseBuyerSelectionConfig(run.config), {
      ...run.config,
      session: { ...run.config.session, automaticChannels: true },
    });
  } finally {
    await run.wire.close();
  }
});

void test('a slow snapshot cannot discard a healthy seller or consume its quote window', async () => {
  const run = await selectionFixture();
  try {
    const healthy = run.config.sellers[0]!;
    const slow = { ...healthy, nodeId: '3'.repeat(64) };
    const result = await selectVerifiedBuyerQuote(
      { ...run.config, sellers: [healthy, slow] },
      {
        ...run.dependencies,
        snapshotMs: 500,
        async connect(seller) {
          if (seller.nodeId === healthy.nodeId) return run.client;
          return {
            async getCatalog(signal?: AbortSignal) {
              await new Promise<void>((_resolve, reject) =>
                signal?.addEventListener(
                  'abort',
                  () => reject(new Error('synthetic timeout')),
                  { once: true },
                ),
              );
              throw new Error('unreachable');
            },
            async getPresence() {
              throw new Error('unused');
            },
            async requestOffer() {
              throw new Error('unused');
            },
            async close() {},
          };
        },
      },
    );
    assert.equal(result.ok, true);
    assert.equal(run.wire.queries, 3);
  } finally {
    await run.wire.close();
  }
});

const declaredModel = (meteringMode?: ControlMeteringMode) =>
  selectionFixture(
    false,
    (context) => ({
      ...context,
      models: context.models.map((model) => ({
        ...model,
        reasoning: [REASONING_LEVELS.OFF, REASONING_LEVELS.LOW],
        meteringMode: meteringMode ?? model.meteringMode,
      })),
    }),
    undefined,
    { modelId: MODEL_IDS.GPT_OSS_20B },
  );

void test('a seller that signs a metering mode its model cannot use never takes the question from the others', async () => {
  const wrong = await declaredModel(CONTROL_METERING_MODES.RECOUNTED);
  const honest = await declaredModel();
  try {
    honest.catalog.models[0]!.reasoning = [REASONING_LEVELS.OFF];
    honest.context.catalog = await signPublicV2(
      honest.catalog,
      honest.nodeSigner,
    );
    const failures: SellerFailure[] = [];
    let report!: () => void;
    const reported = new Promise<void>((resolve) => {
      report = resolve;
    });
    const result = await selectVerifiedBuyerQuote(
      {
        request: {
          ...wrong.config.request,
          reasoning: REASONING_LEVELS.LOW,
          lowestReasoning: REASONING_LEVELS.OFF,
        },
        sellers: [...wrong.config.sellers, ...honest.config.sellers],
      },
      {
        ...wrong.dependencies,
        connect: async (seller) =>
          seller.nodeId === wrong.catalog.nodeId
            ? wrong.client
            : {
                getCatalog: honest.client.getCatalog.bind(honest.client),
                getPresence: honest.client.getPresence.bind(honest.client),
                close: honest.client.close.bind(honest.client),
                async requestOffer(params, signal) {
                  await reported;
                  return honest.client.requestOffer(params, signal);
                },
              },
        onSellerFailure: (failure) => {
          failures.push(failure);
          report();
        },
      },
    );
    assert.equal(
      result.ok && result.winner.candidate.nodeId,
      honest.catalog.nodeId,
    );
    assert.deepEqual(
      failures.map(({ nodeId, code }) => [nodeId, code]),
      [[wrong.catalog.nodeId, CONTROL_CODES.POLICY]],
    );
    assert.notEqual(
      wrong.dependencies.stats.get(wrong.catalog.nodeId)?.cooldownUntil ?? null,
      null,
    );
  } finally {
    await wrong.wire.close();
    await honest.wire.close();
  }
});

void test('a buffered downgrade that expires while exact offers are pending cannot be returned', async () => {
  const [exact, lower] = await Promise.all([declaredModel(), declaredModel()]);
  try {
    lower.catalog.models[0]!.reasoning = [REASONING_LEVELS.OFF];
    lower.context.catalog = await signPublicV2(lower.catalog, lower.nodeSigner);
    let now = exact.context.now();
    let refuse!: () => void;
    const refused = new Promise<void>((resolve) => {
      refuse = resolve;
    });
    const result = await selectVerifiedBuyerQuote(
      {
        request: {
          ...exact.config.request,
          reasoning: REASONING_LEVELS.LOW,
          lowestReasoning: REASONING_LEVELS.OFF,
        },
        sellers: [...exact.config.sellers, ...lower.config.sellers],
      },
      {
        ...exact.dependencies,
        now: () => now,
        async connect(seller) {
          if (seller.nodeId === exact.catalog.nodeId)
            return {
              getCatalog: exact.client.getCatalog.bind(exact.client),
              getPresence: exact.client.getPresence.bind(exact.client),
              close: exact.client.close.bind(exact.client),
              async requestOffer() {
                await refused;
                throw new Error('synthetic busy');
              },
            };
          return {
            getCatalog: lower.client.getCatalog.bind(lower.client),
            getPresence: lower.client.getPresence.bind(lower.client),
            close: lower.client.close.bind(lower.client),
            async requestOffer(params, signal) {
              const quote = await lower.client.requestOffer(params, signal);
              now = quote.offer.expiresAt;
              refuse();
              return quote;
            },
          };
        },
      },
    );
    assert.deepEqual(result, {
      ok: false,
      code: BUYER_SELECTION_CODES.NO_OFFER,
    });
  } finally {
    await exact.wire.close();
    await lower.wire.close();
  }
});

void test('a pinned quote only connects to the pinned seller', async () => {
  const run = await selectionFixture();
  try {
    const pin = run.config.sellers[0]!;
    const other = { ...pin, nodeId: '3'.repeat(64) };
    const calls: string[] = [];
    const result = await selectVerifiedBuyerQuote(
      { ...run.config, sellers: [other, pin], pinnedNodeId: pin.nodeId },
      {
        ...run.dependencies,
        async connect(seller) {
          calls.push(seller.nodeId);
          if (seller === other) throw new Error('offline');
          return run.client;
        },
      },
    );
    assert.equal(result.ok, true);
    assert.deepEqual(calls, [pin.nodeId]);
  } finally {
    await run.wire.close();
  }
});

void test('a busy catalog or presence gets one retry on the same client and deadline', async (t) => {
  for (const method of ['getCatalog', 'getPresence'] as const) {
    const run = await selectionFixture();
    t.after(run.wire.close);
    const connect = t.mock.method(run.dependencies, 'connect');
    const read = t.mock.method(run.client, method);
    read.mock.mockImplementationOnce(async () => {
      throw new SellerRefusal(CONTROL_CODES.BUSY);
    });
    const result = await selectVerifiedBuyerQuote(run.config, run.dependencies);
    assert.equal(result.ok, true, method);
    assert.equal(connect.mock.callCount(), 1);
    assert.equal(read.mock.callCount(), 2);
    assert.equal(
      read.mock.calls[0]!.arguments[0],
      read.mock.calls[1]!.arguments[0],
    );
    assert.equal(run.dependencies.stats.get(run.catalog.nodeId)?.failures, 0);
  }
});

void test('persistent snapshot BUSY is reported without retirement, cache eviction or cooldown', async (t) => {
  const run = await selectionFixture();
  t.after(run.wire.close);
  const snapshots = createSnapshotCache();
  const retire = t.mock.method(snapshots, 'retire');
  const drop = t.mock.method(snapshots, 'drop');
  const close = t.mock.method(run.client, 'close');
  const read = t.mock.method(run.client, 'getCatalog', async () => {
    throw new SellerRefusal(CONTROL_CODES.BUSY);
  });
  const reports: SellerFailure[] = [];
  const result = await verifiedSnapshots(
    run.config,
    {
      ...run.dependencies,
      snapshots,
      onSellerFailure: (failure) => reports.push(failure),
    },
    new AbortController().signal,
  );
  assert.deepEqual(result, []);
  assert.equal(read.mock.callCount(), 2);
  assert.equal(close.mock.callCount(), 1);
  assert.equal(retire.mock.callCount(), 0);
  assert.equal(drop.mock.callCount(), 0);
  assert.equal(run.dependencies.stats.size, 0);
  assert.deepEqual(reports, [
    {
      nodeId: run.catalog.nodeId,
      phase: SELLER_FAILURE_PHASES.CONNECT,
      code: CONTROL_CODES.BUSY,
    },
  ]);
});

void test('the snapshot deadline can cut the busy retry short without penalizing the seller', async (t) => {
  const run = await selectionFixture();
  t.after(run.wire.close);
  const read = t.mock.method(run.client, 'getCatalog', async () => {
    throw new SellerRefusal(CONTROL_CODES.BUSY);
  });
  const result = await selectVerifiedBuyerQuote(run.config, {
    ...run.dependencies,
    snapshotMs: 10,
  });
  assert.equal(result.ok, false);
  assert.equal(read.mock.callCount(), 1);
  assert.equal(run.dependencies.stats.size, 0);
});
