import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { Connection, Endpoint, EndpointAddr } from '@number0/iroh';

import {
  BUYER_SELECTION_CODES,
  SELLER_FAILURE_PHASES,
} from '@gyblos/buyer/constants';
import { createBuyerControlClient } from '@gyblos/buyer/control';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { selectWinner } from '@gyblos/buyer/free-selection';
import {
  selectVerifiedBuyerQuote,
  type BuyerControlClient,
  type VerifiedSelectionDependencies,
} from '@gyblos/buyer/selection';
import { createSnapshotCache } from '@gyblos/buyer/selection-cache';
import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import type { LocalSellerStats } from '@gyblos/buyer/selection-stats';
import { SELLER_BADGES } from '@gyblos/core/constants';
import { createSellerControlService } from '@gyblos/node/control';
import {
  CONTROL_LIMITS,
  CONTROL_METHODS,
  MODEL_IDS,
  REASONING_LEVELS,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';
import {
  ControlFrameReader,
  encodeControlFrame,
} from '@gyblos/protocol/control-framing';
import type { PublicCatalogV2 } from '@gyblos/protocol/control-types';
import { signPublicV2 } from '@gyblos/protocol/public-v2';

import { selectionFixture } from './support/buyer-selection';
import { controlFixture } from './support/control-fixture';

type Fixture = Awaited<ReturnType<typeof controlFixture>>;
type Failure = Parameters<
  NonNullable<VerifiedSelectionDependencies['onSellerFailure']>
>[0];

async function isolatedHome(context: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'buyer-round4-'));
  const originalDirectory = process.cwd();
  const originalHome = process.env.GYBLOS_HOME;
  const originalLabHome = process.env.GYBLOS_LAB_HOME;
  process.chdir(directory);
  process.env.GYBLOS_HOME = join(directory, 'product');
  process.env.GYBLOS_LAB_HOME = join(directory, 'lab');
  context.after(async () => {
    process.chdir(originalDirectory);
    if (originalHome === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = originalHome;
    if (originalLabHome === undefined) delete process.env.GYBLOS_LAB_HOME;
    else process.env.GYBLOS_LAB_HOME = originalLabHome;
    await rm(directory, { recursive: true, force: true });
  });
}

async function restrictReasoning(source: Fixture, level: ReasoningLevel) {
  const catalog: PublicCatalogV2 = {
    ...source.catalog,
    models: source.catalog.models.map((model) => ({
      ...model,
      reasoning: [level],
    })),
  };
  source.context.catalog = await signPublicV2(catalog, source.nodeSigner);
  source.context.models = source.context.models.map((model) => ({
    ...model,
    reasoning: [level],
  }));
}

function twoSellerRig(first: Fixture, second: Fixture) {
  const sources = [first, second];
  const services = sources.map((entry) =>
    createSellerControlService({
      context: entry.context,
      ownerSigner: entry.ownerSigner,
      nodeSigner: entry.nodeSigner,
    }),
  );
  const sellers = sources.map(({ catalog }) => ({
    owner: catalog.owner,
    nodeId: catalog.nodeId,
    relayUrl: null,
    directAddresses: [],
  }));
  const {
    buyer,
    buyerNodeId,
    catalogDigest: _digest,
    ...request
  } = first.request.params;
  const config: BuyerSelectionConfig = {
    request: {
      ...request,
      lowestReasoning: null,
      minimumBadge: SELLER_BADGES.DECLARED_USAGE,
      retention: [first.catalog.dataPolicy.retention],
    },
    sellers,
  };
  let queries = 0;
  const client = (index: number) =>
    createBuyerControlClient(
      {
        localNodeId: buyerNodeId,
        remoteNodeId: sources[index]!.catalog.nodeId,
        exchange: (value, signal) => {
          queries++;
          return services[index]!.respond(
            value,
            buyerNodeId,
            signal ?? new AbortController().signal,
          );
        },
        close: async () => {},
      },
      { ...sources[index]!.trust(), now: sources[index]!.context.now },
    );
  return {
    sellers,
    config,
    client,
    indexOf: (nodeId: string) =>
      sellers.findIndex((entry) => entry.nodeId === nodeId),
    queries: () => queries,
    buyer,
    now: first.context.now,
  };
}

function staticEndpoint(
  entries: readonly { source: Fixture; silent: boolean }[],
) {
  return {
    id: () => ({
      toString: () => entries[0]!.source.request.params.buyerNodeId,
    }),
    connect: async (remote: EndpointAddr) => {
      const entry = entries.find(
        (item) => item.source.catalog.nodeId === remote.id().toString(),
      );
      if (!entry) throw new Error('Synthetic unreachable seller');
      const source = entry.source;
      source.context.endpoint = { relayUrl: null, directAddresses: [] };
      const service = createSellerControlService({
        context: source.context,
        ownerSigner: source.ownerSigner,
        nodeSigner: source.nodeSigner,
      });
      let closeStream!: () => void;
      const tillClosed = new Promise<void>((resolve) => {
        closeStream = resolve;
      });
      let hanging = false;
      return {
        remoteId: () => remote.id(),
        closeReason: () => null,
        close: () => closeStream(),
        openBi: async () => {
          let response: Uint8Array = new Uint8Array();
          let offset = 0;
          return {
            send: {
              writeAll: async (bytes: number[]) => {
                const reader = new ControlFrameReader(
                  CONTROL_LIMITS.requestBytes,
                );
                reader.push(Uint8Array.from(bytes));
                const value = reader.finish();
                const method = (value as { method?: unknown }).method;
                if (entry.silent && method === CONTROL_METHODS.OFFER) {
                  hanging = true;
                  return;
                }
                response = encodeControlFrame(
                  await service.respond(
                    value,
                    source.request.params.buyerNodeId,
                    new AbortController().signal,
                  ),
                  CONTROL_LIMITS.responseBytes,
                );
              },
              finish: async () => {},
            },
            recv: {
              readExact: async (size: number) => {
                if (hanging) {
                  await tillClosed;
                  throw new Error('Synthetic closed stream');
                }
                const bytes = response.slice(offset, offset + size);
                offset += size;
                return [...bytes];
              },
              read: async () => [],
            },
          };
        },
      } as unknown as Connection;
    },
  } as unknown as Endpoint;
}

void test('a silent exact-level seller never releases a cheaper downgrade quote', async (context) => {
  await isolatedHome(context);
  const low = await controlFixture(false, MODEL_IDS.GPT_OSS_20B);
  const off = await controlFixture(false, MODEL_IDS.GPT_OSS_20B);
  await restrictReasoning(low, REASONING_LEVELS.LOW);
  await restrictReasoning(off, REASONING_LEVELS.OFF);
  const {
    buyer,
    buyerNodeId: _node,
    catalogDigest: _digest,
    ...request
  } = low.request.params;
  const config: BuyerSelectionConfig = {
    request: {
      ...request,
      reasoning: REASONING_LEVELS.LOW,
      lowestReasoning: REASONING_LEVELS.OFF,
      minimumBadge: SELLER_BADGES.DECLARED_USAGE,
      retention: [low.catalog.dataPolicy.retention],
    },
    sellers: [low, off].map(({ catalog }) => ({
      owner: catalog.owner,
      nodeId: catalog.nodeId,
      relayUrl: null,
      directAddresses: [],
    })),
    quoteWindowMs: 300,
  };
  const prepared = {
    config,
    discovery: undefined,
    stats: { rows: new Map<string, LocalSellerStats>(), save: async () => {} },
  };
  const options = {
    endpoint: staticEndpoint([
      { source: low, silent: true },
      { source: off, silent: false },
    ]),
    buyer,
    relayOnly: false,
    now: low.context.now,
  };
  await assert.rejects(
    selectWinner(
      prepared,
      options,
      new Set(),
      new AbortController().signal,
      config.request,
    ),
    (error: unknown) =>
      error instanceof FreeSelectionFailure &&
      error.decision.code === BUYER_SELECTION_CODES.NO_OFFER,
  );
});

void test('a remembered seller whose catalog lists the model is not refetched when another lacks it', async (context) => {
  await isolatedHome(context);
  const first = await controlFixture(true);
  const second = await controlFixture(true);
  const fresh = 'fresh-model';
  const catalog: PublicCatalogV2 = {
    ...second.catalog,
    sequence: 10,
    models: [
      ...second.catalog.models,
      { ...second.catalog.models[0]!, modelId: fresh },
    ],
  };
  second.context.catalog = await signPublicV2(catalog, second.nodeSigner);
  second.context.models = [
    ...second.context.models,
    {
      ...second.context.models[0]!,
      selection: { ...second.context.models[0]!.selection, modelId: fresh },
    },
  ];
  const rig = twoSellerRig(first, second);
  const dependencies = {
    buyer: rig.buyer,
    stats: new Map<string, LocalSellerStats>(),
    now: rig.now,
    random: () => 0,
    snapshots: createSnapshotCache(),
    connect: async (seller: { nodeId: string }) =>
      rig.client(rig.indexOf(seller.nodeId)),
  };
  assert.equal(
    (await selectVerifiedBuyerQuote(rig.config, dependencies)).ok,
    true,
  );
  const selection = { ...rig.config.request.selection, modelId: fresh };
  const before = rig.queries();
  const rejected = await selectVerifiedBuyerQuote(
    {
      ...rig.config,
      request: { ...rig.config.request, selection, maxTokens: 10_000_000 },
    },
    dependencies,
  );
  assert.equal(rejected.ok, false);
  assert.equal(rig.queries() - before, 2);
});

void test('a remembered exact seller whose dial outlives its deadline never releases a downgrade', async (context) => {
  await isolatedHome(context);
  const low = await controlFixture(false, MODEL_IDS.GPT_OSS_20B);
  const off = await controlFixture(false, MODEL_IDS.GPT_OSS_20B);
  await restrictReasoning(low, REASONING_LEVELS.LOW);
  await restrictReasoning(off, REASONING_LEVELS.OFF);
  const rig = twoSellerRig(low, off);
  const config: BuyerSelectionConfig = {
    ...rig.config,
    request: {
      ...rig.config.request,
      reasoning: REASONING_LEVELS.LOW,
      lowestReasoning: REASONING_LEVELS.OFF,
    },
    quoteWindowMs: 300,
  };
  let hangExact = false;
  const failures: Failure[] = [];
  const dependencies = {
    buyer: rig.buyer,
    stats: new Map<string, LocalSellerStats>(),
    now: rig.now,
    random: () => 0,
    snapshots: createSnapshotCache(),
    snapshotMs: 800,
    windowMs: 300,
    onSellerFailure: (failure: Failure) => failures.push(failure),
    connect: async (seller: { nodeId: string }) => {
      if (hangExact && seller.nodeId === rig.sellers[0]!.nodeId)
        return new Promise<BuyerControlClient>(() => {});
      return rig.client(rig.indexOf(seller.nodeId));
    },
  };
  assert.equal((await selectVerifiedBuyerQuote(config, dependencies)).ok, true);
  hangExact = true;
  const result = await selectVerifiedBuyerQuote(config, dependencies);
  assert.equal(result.ok, false);
  assert.ok(
    failures.some(
      (failure) =>
        failure.nodeId === rig.sellers[0]!.nodeId &&
        failure.phase === SELLER_FAILURE_PHASES.TIMEOUT,
    ),
  );
});

void test('a pinned remembered seller is refreshed when its catalog newly lists the model', async (context) => {
  await isolatedHome(context);
  const run = await selectionFixture(true);
  context.after(() => run.wire.close());
  const dependencies = {
    ...run.dependencies,
    snapshots: createSnapshotCache(),
    connect: async () => run.client,
  };
  assert.equal(
    (await selectVerifiedBuyerQuote(run.config, dependencies)).ok,
    true,
  );
  const modelId = 'fresh-model';
  const selection = { ...run.config.request.selection, modelId };
  const catalog: PublicCatalogV2 = {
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
