import assert from 'node:assert/strict';
import test from 'node:test';

import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { discoverBuyerSellers } from '@gyblos/buyer/discovery';
import { buyerDiscoveryState } from '@gyblos/buyer/discovery-storage';
import { BuyerSelectionError } from '@gyblos/buyer/selection-config';
import { catalogDigestV2, signPublicV2 } from '@gyblos/protocol/public-v2';

import {
  discoveryHome,
  discoveryResponse,
  discoveryRun,
} from './support/buyer-discovery';

type Run = Awaited<ReturnType<typeof discoveryRun>>;

async function forkOf(run: Run) {
  const altered = {
    ...run.catalog,
    dataPolicy: { ...run.catalog.dataPolicy },
    models: run.catalog.models.map((model) => ({
      ...model,
      contextTokens: model.contextTokens + 1,
    })),
  };
  return {
    catalog: await signPublicV2(altered, run.nodeSigner),
    presence: await signPublicV2(
      { ...run.known.presence!, catalogDigest: await catalogDigestV2(altered) },
      run.nodeSigner,
    ),
  };
}

async function interruptedOnSecondPage(
  second: (controller: AbortController) => Response,
) {
  const home = await discoveryHome();
  const run = await discoveryRun();
  try {
    assert.equal(await home.state.observe(run.known), true);
    const fork = await forkOf(run);
    const controller = new AbortController();
    let page = 0;
    await assert.rejects(
      discoverBuyerSellers(run.config, home.state, {
        fetch: async () =>
          ++page === 1
            ? discoveryResponse([fork], 'second')
            : second(controller),
        now: run.context.now,
        signal: controller.signal,
      }),
    );
    assert.equal(page, 2);
    const restarted = await buyerDiscoveryState(home.environment);
    assert.equal(await restarted.observe(run.known), false);
  } finally {
    await run.wire.close();
    await home.close();
  }
}

void test('cancellation on a later index page still persists evidence verified on earlier pages', async () => {
  await interruptedOnSecondPage((controller) => {
    controller.abort();
    return discoveryResponse([]);
  });
});

void test('a failed later index page still persists evidence verified on earlier pages', async () => {
  await interruptedOnSecondPage(
    () => new Response(JSON.stringify({}), { status: 500 }),
  );
});

void test('cancellation as an index page arrives still persists its verified evidence', async () => {
  const home = await discoveryHome();
  const run = await discoveryRun();
  try {
    assert.equal(await home.state.observe(run.known), true);
    const fork = await forkOf(run);
    const controller = new AbortController();
    let fetched = false;
    await assert.rejects(
      discoverBuyerSellers(run.config, home.state, {
        fetch: async () => {
          fetched = true;
          return discoveryResponse([fork]);
        },
        now: () => {
          if (fetched) controller.abort();
          return run.context.now();
        },
        signal: controller.signal,
      }),
    );
    const restarted = await buyerDiscoveryState(home.environment);
    assert.equal(await restarted.observe(run.known), false);
  } finally {
    await run.wire.close();
    await home.close();
  }
});

void test('cancellation after an open identity check keeps every verified entry of that seller', async () => {
  const home = await discoveryHome();
  const configured = await discoveryRun();
  const open = await discoveryRun();
  try {
    assert.equal(await home.state.observe(open.known), true);
    const fork = await forkOf(open);
    const controller = new AbortController();
    let page = 0;
    let looked = false;
    await assert.rejects(
      discoverBuyerSellers(
        {
          ...configured.config,
          identity: { rpcUrl: 'https://rpc.test' },
          discovery: { ...configured.config.discovery, open: true },
        },
        home.state,
        {
          fetch: async () =>
            ++page === 1
              ? discoveryResponse([configured.entry, open.entry], 'second')
              : discoveryResponse([fork]),
          now: configured.context.now,
          openRelay: 'iroh://relay.test',
          random: () => 0,
          signal: controller.signal,
          verifyIdentity: async (seller) => {
            if (seller.nodeId === open.catalog.nodeId) {
              looked = true;
              controller.abort();
            }
            return true;
          },
        },
      ),
    );
    assert.equal(looked, true);
    const restarted = await buyerDiscoveryState(home.environment);
    assert.equal(await restarted.observe(open.known), false);
  } finally {
    await configured.wire.close();
    await open.wire.close();
    await home.close();
  }
});

type Page = [unknown[], string | null];

async function refreshPages(
  pages: (run: Run, fork: unknown) => Page[],
  abortAfter?: number,
) {
  const home = await discoveryHome();
  const run = await discoveryRun();
  try {
    assert.equal(await home.state.observe(run.known), true);
    const listed = pages(run, await forkOf(run));
    const controller = new AbortController();
    let page = 0;
    const error = await discoverBuyerSellers(run.config, home.state, {
      fetch: async () => discoveryResponse(...listed[page++]!),
      now: () => {
        if (page === abortAfter) controller.abort();
        return run.context.now();
      },
      signal: controller.signal,
    }).then(
      () => undefined,
      (failure: unknown) => failure,
    );
    const restarted = await buyerDiscoveryState(home.environment);
    return {
      error,
      page,
      conflicted: !(await restarted.observe(run.known)),
    };
  } finally {
    await run.wire.close();
    await home.close();
  }
}

const cancelled = (error: unknown) =>
  error instanceof DOMException && error.name === 'AbortError';

void test('cancellation while an index page is processed fetches no later page', async () => {
  const result = await refreshPages((_run, fork) => [[[fork], 'second']], 1);
  assert.equal(cancelled(result.error), true);
  assert.equal(result.page, 1);
  assert.equal(result.conflicted, true);
});

void test('cancellation while a cycling index page is processed reports the cancellation', async () => {
  const result = await refreshPages(
    (run, fork) => [
      [[run.entry], 'repeat'],
      [[fork], 'repeat'],
    ],
    2,
  );
  assert.equal(cancelled(result.error), true);
  assert.equal(result.conflicted, true);
});

void test('a cursor cycle still persists evidence verified on earlier pages', async () => {
  const result = await refreshPages((_run, fork) => [
    [[fork], 'repeat'],
    [[], 'repeat'],
  ]);
  assert.ok(result.error instanceof BuyerSelectionError);
  assert.equal(result.error.code, BUYER_SELECTION_CODES.DISCOVERY_LIMIT);
  assert.equal(result.page, 2);
  assert.equal(result.conflicted, true);
});

void test('cancellation during an open identity batch keeps the decisions already made', async (t) => {
  const home = await discoveryHome();
  t.after(home.close);
  const first = await discoveryRun();
  t.after(() => first.wire.close());
  const next = await discoveryRun();
  t.after(() => next.wire.close());
  assert.equal(await home.state.observe(first.known), true);
  const fork = await forkOf(first);
  const controller = new AbortController();
  let batched = 0;
  await assert.rejects(
    discoverBuyerSellers(
      {
        ...first.config,
        sellers: [],
        identity: { rpcUrl: 'https://rpc.test' },
        discovery: { ...first.config.discovery, open: true },
      },
      home.state,
      {
        now: first.context.now,
        signal: controller.signal,
        openRelay: 'iroh://relay.test',
        fetch: async () => discoveryResponse([fork, next.entry]),
        random: () => 0.999_999,
        verifyIdentity: async () => true,
        verifyIdentities: async (sellers, signal, decided) => {
          if (!sellers.length) return [];
          batched = sellers.length;
          await decided?.(true);
          controller.abort();
          signal?.throwIfAborted();
          return [];
        },
      },
    ),
    cancelled,
  );
  assert.equal(batched, 2);
  const restarted = await buyerDiscoveryState(home.environment);
  assert.equal(await restarted.observe(first.known), false);
});
