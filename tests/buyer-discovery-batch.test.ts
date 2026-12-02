import assert from 'node:assert/strict';
import test from 'node:test';

import { discoverBuyerSellers } from '@gyblos/buyer/discovery';
import { buyerDiscoveryState } from '@gyblos/buyer/discovery-storage';
import { PUBLIC_RECORD_KINDS } from '@gyblos/protocol/constants';
import { catalogDigestV2, signPublicV2 } from '@gyblos/protocol/public-v2';

import {
  discoveryHome,
  discoveryResponse,
  discoveryRun,
} from './support/buyer-discovery';

void test('a poisoned configured entry does not discard fork evidence verified in the same refresh', async () => {
  const home = await discoveryHome();
  const victim = await discoveryRun();
  const poisoned = await discoveryRun();
  try {
    assert.equal(await home.state.observe(victim.known), true);
    const altered = {
      ...victim.catalog,
      dataPolicy: { ...victim.catalog.dataPolicy },
      models: victim.catalog.models.map((model) => ({
        ...model,
        contextTokens: model.contextTokens + 1,
      })),
    };
    const forkCatalog = await signPublicV2(altered, victim.nodeSigner);
    const forkPresence = await signPublicV2(
      {
        ...victim.known.presence!,
        catalogDigest: await catalogDigestV2(altered),
      },
      victim.nodeSigner,
    );
    poisoned.config.sellers[0]!.withdrawal = await signPublicV2(
      {
        schemaVersion: poisoned.catalog.schemaVersion,
        kind: PUBLIC_RECORD_KINDS.WITHDRAWAL,
        owner: poisoned.catalog.owner,
        nodeId: poisoned.catalog.nodeId,
        sequence: poisoned.catalog.sequence + 2,
        issuedAt: poisoned.context.now(),
        expiresAt: poisoned.context.now() + 10000,
        catalogDigest: 'f'.repeat(64),
      },
      poisoned.nodeSigner,
    );
    const config = await discoverBuyerSellers(
      {
        ...victim.config,
        sellers: [...victim.config.sellers, ...poisoned.config.sellers],
      },
      home.state,
      {
        fetch: async () =>
          discoveryResponse([
            { catalog: forkCatalog, presence: forkPresence },
            poisoned.entry,
          ]),
        now: victim.context.now,
      },
    );
    assert.equal(config.sellers.length, 0);
    const restarted = await buyerDiscoveryState(home.environment);
    assert.equal(await restarted.observe(victim.known), false);
    assert.equal(
      restarted.eligible(victim.config.sellers, victim.context.now()).length,
      0,
    );
  } finally {
    await victim.wire.close();
    await poisoned.wire.close();
    await home.close();
  }
});

void test('cancellation during configured verification still persists later verified conflicts', async () => {
  const home = await discoveryHome();
  const victim = await discoveryRun();
  const poisoned = await discoveryRun();
  try {
    assert.equal(await home.state.observe(victim.known), true);
    const altered = {
      ...victim.catalog,
      dataPolicy: { ...victim.catalog.dataPolicy },
      models: victim.catalog.models.map((model) => ({
        ...model,
        contextTokens: model.contextTokens + 1,
      })),
    };
    const forkCatalog = await signPublicV2(altered, victim.nodeSigner);
    const forkPresence = await signPublicV2(
      {
        ...victim.known.presence!,
        catalogDigest: await catalogDigestV2(altered),
      },
      victim.nodeSigner,
    );
    poisoned.config.sellers[0]!.withdrawal = await signPublicV2(
      {
        schemaVersion: poisoned.catalog.schemaVersion,
        kind: PUBLIC_RECORD_KINDS.WITHDRAWAL,
        owner: poisoned.catalog.owner,
        nodeId: poisoned.catalog.nodeId,
        sequence: poisoned.catalog.sequence + 1,
        issuedAt: poisoned.context.now(),
        expiresAt: poisoned.context.now() + 10000,
        catalogDigest: await catalogDigestV2(poisoned.catalog),
      },
      poisoned.nodeSigner,
    );
    const controller = new AbortController();
    let fetched = false;
    const now = () => {
      if (fetched) controller.abort();
      return victim.context.now();
    };
    await assert.rejects(
      discoverBuyerSellers(
        {
          ...victim.config,
          sellers: [...poisoned.config.sellers, ...victim.config.sellers],
        },
        home.state,
        {
          fetch: async () => {
            fetched = true;
            return discoveryResponse([
              poisoned.entry,
              { catalog: forkCatalog, presence: forkPresence },
            ]);
          },
          now,
          signal: controller.signal,
        },
      ),
    );
    const restarted = await buyerDiscoveryState(home.environment);
    assert.equal(await restarted.observe(victim.known), false);
  } finally {
    await victim.wire.close();
    await poisoned.wire.close();
    await home.close();
  }
});

void test('mixed configured and open evidence commits one replay batch', async () => {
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
    await discoverBuyerSellers(
      {
        ...configured.config,
        identity: { rpcUrl: 'https://rpc.test' },
        discovery: { ...configured.config.discovery, open: true },
      },
      home.state,
      {
        fetch: async () => discoveryResponse([configured.entry, open.entry]),
        now: configured.context.now,
        openRelay: 'iroh://relay.test',
        verifyIdentity: async () => true,
      },
    );
    assert.equal(batches, 1);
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
