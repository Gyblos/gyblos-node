import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import test from 'node:test';

import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { buyerDiscoveryState } from '@gyblos/buyer/discovery-storage';

import { discoveryHome, discoveryRun } from './support/buyer-discovery';

void test('unchanged repeated observations stay off the durability path', async () => {
  const home = await discoveryHome();
  const run = await discoveryRun();
  let directorySyncs = 0;
  const state = await buyerDiscoveryState(home.environment, undefined, {
    platform: process.platform,
    syncDirectory: async () => {
      directorySyncs += 1;
    },
  });
  try {
    assert.equal(await state.observe(run.known), true);
    assert.equal(directorySyncs, 1);
    for (let index = 0; index < 20; index += 1)
      assert.equal(await state.observe(run.known), true);
    assert.equal(directorySyncs, 1);
  } finally {
    await run.wire.close();
    await home.close();
  }
});
void test('restart completes durability inherited from an interrupted rename', async () => {
  const home = await discoveryHome();
  const run = await discoveryRun();
  let directorySyncs = 0;
  let failSync = true;
  const access = {
    platform: process.platform,
    syncDirectory: async () => {
      directorySyncs += 1;
      if (failSync) throw new Error('synthetic directory sync failure');
    },
  };
  try {
    const interrupted = await buyerDiscoveryState(
      home.environment,
      undefined,
      access,
    );
    await assert.rejects(interrupted.observe(run.known));
    await assert.rejects(
      buyerDiscoveryState(home.environment, undefined, access),
      { code: BUYER_SELECTION_CODES.DISCOVERY_STATE },
    );
    failSync = false;
    directorySyncs = 0;
    const restarted = await buyerDiscoveryState(
      home.environment,
      undefined,
      access,
    );
    assert.equal(directorySyncs, 1);
    assert.equal(await restarted.observe(run.known), true);
    assert.equal(directorySyncs, 1);
  } finally {
    await run.wire.close();
    await home.close();
  }
});
void test('one batch of changed observations enters the durability path once', async () => {
  const home = await discoveryHome();
  const run = await discoveryRun();
  let directorySyncs = 0;
  const state = await buyerDiscoveryState(home.environment, undefined, {
    platform: process.platform,
    syncDirectory: async () => {
      directorySyncs += 1;
    },
  });
  try {
    const sellers = Array.from({ length: 20 }, (_, index) => {
      const nodeId = (index + 1).toString(16).padStart(64, '0');
      return {
        ...run.known,
        catalog: { ...run.known.catalog, nodeId },
        presence: { ...run.known.presence!, nodeId },
      };
    });
    await state.observeMany(sellers);
    assert.equal(directorySyncs, 1);
    const restarted = await buyerDiscoveryState(home.environment);
    assert.equal(
      restarted.eligible(
        sellers.map((seller) => ({
          owner: seller.catalog.owner,
          nodeId: seller.catalog.nodeId,
        })),
        run.context.now(),
      ).length,
      sellers.length,
    );
  } finally {
    await run.wire.close();
    await home.close();
  }
});
void test('one batch preserves same-sequence conflict ordering', async () => {
  const home = await discoveryHome();
  const run = await discoveryRun();
  try {
    const fork = {
      ...run.known,
      presence: {
        ...run.known.presence!,
        issuedAt: run.known.presence!.issuedAt + 1,
      },
    };
    await home.state.observeMany([run.known, fork]);
    const eligible = (state: typeof home.state) =>
      state.eligible(run.config.sellers, run.context.now()).length;
    assert.equal(eligible(home.state), 0);
    const restarted = await buyerDiscoveryState(home.environment);
    assert.equal(
      eligible(restarted),
      0,
      'the conflict tombstone must survive restart',
    );
    assert.equal(await restarted.observe(run.known), false);
  } finally {
    await run.wire.close();
    await home.close();
  }
});
void test('cross-catalog presence forks are blocked in either batch order', async () => {
  for (const reverse of [false, true]) {
    const home = await discoveryHome();
    const run = await discoveryRun();
    try {
      const newer = {
        ...run.known,
        catalog: { ...run.known.catalog, sequence: 9 },
        presence: { ...run.known.presence!, sequence: 10 },
      };
      const older = {
        ...run.known,
        catalog: { ...run.known.catalog, sequence: 8 },
        presence: {
          ...run.known.presence!,
          sequence: 10,
          issuedAt: run.known.presence!.issuedAt + 1,
        },
      };
      await home.state.observeMany(reverse ? [older, newer] : [newer, older]);
      const eligible = (state: typeof home.state) =>
        state.eligible(run.config.sellers, run.context.now()).length;
      assert.equal(eligible(home.state), 0);
      assert.equal(eligible(await buyerDiscoveryState(home.environment)), 0);
    } finally {
      await run.wire.close();
      await home.close();
    }
  }
});
void test('an unchanged observation completes durability inherited from a foreign write', async () => {
  const home = await discoveryHome();
  const run = await discoveryRun();
  let foreignSyncs = 0;
  const silentAccess = {
    platform: process.platform,
    syncDirectory: async () => {},
  };
  const witnessAccess = {
    platform: process.platform,
    syncDirectory: async () => {
      foreignSyncs += 1;
    },
  };
  try {
    const witness = await buyerDiscoveryState(
      home.environment,
      undefined,
      witnessAccess,
    );
    const foreign = await buyerDiscoveryState(
      home.environment,
      undefined,
      silentAccess,
    );
    assert.equal(await foreign.observe(run.known), true);
    assert.equal(await witness.observe(run.known), true);
    assert.equal(foreignSyncs, 1);
    assert.equal(await witness.observe(run.known), true);
    assert.equal(foreignSyncs, 1);
  } finally {
    await run.wire.close();
    await home.close();
  }
});
