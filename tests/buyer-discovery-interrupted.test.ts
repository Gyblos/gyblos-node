import assert from 'node:assert/strict';
import test from 'node:test';

import { discoverBuyerSellers } from '@gyblos/buyer/discovery';
import { buyerDiscoveryState } from '@gyblos/buyer/discovery-storage';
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
  second: (signal: AbortController) => Response,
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

void test('an uninterrupted multi-page mixed refresh commits one replay batch', async () => {
  const home = await discoveryHome();
  const configured = await discoveryRun();
  const open = await discoveryRun();
  try {
    const observeMany = home.state.observeMany.bind(home.state);
    let batches = 0;
    home.state.observeMany = async (
      ...args: Parameters<typeof observeMany>
    ) => {
      batches += 1;
      return observeMany(...args);
    };
    let page = 0;
    const result = await discoverBuyerSellers(
      {
        ...configured.config,
        identity: { rpcUrl: 'https://rpc.test' },
        discovery: { ...configured.config.discovery, open: true },
      },
      home.state,
      {
        fetch: async () =>
          ++page === 1
            ? discoveryResponse([configured.entry], 'second')
            : discoveryResponse([open.entry]),
        now: configured.context.now,
        openRelay: 'iroh://relay.test',
        verifyIdentity: async () => true,
      },
    );
    assert.equal(page, 2);
    assert.equal(result.sellers.length, 2);
    assert.equal(batches, 1);
    const restarted = await buyerDiscoveryState(home.environment);
    assert.equal(
      restarted.eligible(
        [
          ...configured.config.sellers,
          { owner: open.catalog.owner, nodeId: open.catalog.nodeId },
        ],
        configured.context.now(),
      ).length,
      2,
    );
  } finally {
    await configured.wire.close();
    await open.wire.close();
    await home.close();
  }
});
