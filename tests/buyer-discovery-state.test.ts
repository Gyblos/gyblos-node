// Protects persistent replay high-water marks, forks and withdrawal tombstones across restarts.
// All records/signers are synthetic and all files stay in temporary buyer homes.
import assert from 'node:assert/strict';
import {
  chmod,
  lstat,
  open,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import {
  BUYER_DISCOVERY,
  BUYER_SELECTION_CODES,
} from '@gyblos/buyer/constants';
import { buyerDiscoveryState } from '@gyblos/buyer/discovery-storage';
import { homeLayout } from '@gyblos/config/home';
import { CONTROL_CODES, PUBLIC_RECORD_KINDS } from '@gyblos/protocol/constants';

import { discoveryHome, discoveryRun } from './support/buyer-discovery';

void test('discovery replay metadata survives restart and permits only identical equal-sequence refresh', async () => {
  const home = await discoveryHome();
  const run = await discoveryRun();
  try {
    assert.equal(await home.state.observe(run.known), true);
    const restarted = await buyerDiscoveryState(home.environment);
    assert.equal(await restarted.observe(run.known), true);
    assert.equal(
      restarted.eligible(run.config.sellers, run.context.now()).length,
      1,
    );
    const fork = {
      ...run.known,
      presence: {
        ...run.known.presence!,
        issuedAt: run.known.presence!.issuedAt + 1,
      },
    };
    assert.equal(await restarted.observe(fork), false);
    assert.equal(
      (await buyerDiscoveryState(home.environment)).eligible(
        run.config.sellers,
        run.context.now(),
      ).length,
      0,
    );
    const path = join(
      homeLayout(home.environment).roles.buyer,
      BUYER_DISCOVERY.stateFile,
    );
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.equal(
      (await stat(homeLayout(home.environment).roles.buyer)).mode & 0o777,
      0o700,
    );
    const stored = await readFile(path, 'utf8');
    assert.equal(stored.includes('prompt'), false);
    assert.equal(stored.includes('signature'), false);
  } finally {
    await run.wire.close();
    await home.close();
  }
});
void test('unchanged repeated observations do not rewrite the discovery state file', async () => {
  const home = await discoveryHome();
  const run = await discoveryRun();
  try {
    assert.equal(await home.state.observe(run.known), true);
    const path = join(
      homeLayout(home.environment).roles.buyer,
      BUYER_DISCOVERY.stateFile,
    );
    const inode = (await stat(path)).ino;
    assert.equal(await home.state.observe(run.known), true);
    assert.equal(await home.state.observe(run.known), true);
    assert.equal((await stat(path)).ino, inode);
  } finally {
    await run.wire.close();
    await home.close();
  }
});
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
void test('withdrawal tombstones survive restart and expiry; only a later catalog reopens the node', async () => {
  const home = await discoveryHome();
  const run = await discoveryRun();
  try {
    const withdrawn = {
      ...run.known,
      withdrawal: {
        schemaVersion: run.catalog.schemaVersion,
        kind: PUBLIC_RECORD_KINDS.WITHDRAWAL,
        owner: run.catalog.owner,
        nodeId: run.catalog.nodeId,
        sequence: 10,
        issuedAt: run.context.now(),
        expiresAt: run.context.now() + 1000,
        catalogDigest: run.request.params.catalogDigest,
      },
    };
    assert.equal(await home.state.observe(withdrawn), false);
    const state = await buyerDiscoveryState(home.environment);
    assert.equal(
      state.eligible(run.config.sellers, run.context.now() + 2000).length,
      0,
    );
    assert.equal(
      await state.observe({
        ...run.known,
        presence: { ...run.known.presence!, sequence: 11 },
      }),
      false,
    );
    const newer = {
      ...run.known,
      catalog: { ...run.catalog, sequence: 12 },
      presence: { ...run.known.presence!, sequence: 13 },
    };
    assert.equal(await state.observe(newer), true);
    assert.equal(
      state.eligible(run.config.sellers, run.context.now()).length,
      1,
    );
  } finally {
    await run.wire.close();
    await home.close();
  }
});
void test('older catalogs and lower global sequences cannot replace accepted discovery state', async () => {
  const home = await discoveryHome();
  const run = await discoveryRun();
  try {
    await home.state.observe({
      ...run.known,
      catalog: { ...run.catalog, sequence: 10 },
      presence: { ...run.known.presence!, sequence: 11 },
    });
    assert.equal(await home.state.observe(run.known), false);
    assert.equal(
      await home.state.observe({
        ...run.known,
        presence: { ...run.known.presence!, sequence: 100 },
      }),
      false,
    );
    assert.equal(
      await home.state.observe({
        ...run.known,
        catalog: { ...run.catalog, sequence: 12 },
        presence: { ...run.known.presence!, sequence: 13 },
      }),
      false,
    );
    assert.equal(
      home.state.eligible(run.config.sellers, run.context.now()).length,
      0,
    );
  } finally {
    await run.wire.close();
    await home.close();
  }
});
void test('discovery state refuses permissive directories, symlink files and malformed namespaces', async () => {
  const home = await discoveryHome();
  try {
    const directory = homeLayout(home.environment).roles.buyer;
    await chmod(directory, 0o755);
    await assert.rejects(buyerDiscoveryState(home.environment), {
      code: BUYER_SELECTION_CODES.DISCOVERY_STATE,
    });
    await chmod(directory, 0o700);
    const path = join(directory, BUYER_DISCOVERY.stateFile);
    const target = join(home.directory, 'synthetic-state');
    await writeFile(target, '{}', { mode: 0o600 });
    await symlink(target, path);
    await assert.rejects(buyerDiscoveryState(home.environment), {
      code: BUYER_SELECTION_CODES.DISCOVERY_STATE,
    });
  } finally {
    await home.close();
  }
});
void test('a held discovery lock fails closed and never removes another process lock', async () => {
  const home = await discoveryHome();
  const run = await discoveryRun();
  const path = join(
    homeLayout(home.environment).roles.buyer,
    BUYER_DISCOVERY.lockFile,
  );
  const lock = await open(path, 'wx', 0o600);
  try {
    await assert.rejects(home.state.observe(run.known), {
      code: BUYER_SELECTION_CODES.DISCOVERY_STATE,
    });
    assert.ok(await stat(path));
    assert.throws(
      () => home.state.eligible(run.config.sellers, run.context.now()),
      { code: BUYER_SELECTION_CODES.DISCOVERY_STATE },
    );
  } finally {
    await lock.close();
    await run.wire.close();
    await home.close();
  }
});
void test('a lock left by a crashed observer is reclaimed once stale', async () => {
  const home = await discoveryHome();
  const run = await discoveryRun();
  const path = join(
    homeLayout(home.environment).roles.buyer,
    BUYER_DISCOVERY.lockFile,
  );
  try {
    await writeFile(path, '', { mode: 0o600 });
    const stale = new Date(Date.now() - BUYER_DISCOVERY.lockStaleMs - 1_000);
    await utimes(path, stale, stale);
    assert.equal(await home.state.observe(run.known), true);
    assert.equal(
      home.state.eligible(run.config.sellers, run.context.now()).length,
      1,
    );
  } finally {
    await run.wire.close();
    await home.close();
  }
});
void test('a fresh lock left in place is never removed by a failed claim', async () => {
  const home = await discoveryHome();
  const run = await discoveryRun();
  const path = join(
    homeLayout(home.environment).roles.buyer,
    BUYER_DISCOVERY.lockFile,
  );
  try {
    await writeFile(path, '', { mode: 0o600 });
    await assert.rejects(home.state.observe(run.known), {
      code: BUYER_SELECTION_CODES.DISCOVERY_STATE,
    });
    assert.equal((await lstat(path)).isFile(), true);
  } finally {
    await run.wire.close();
    await home.close();
  }
});
void test('concurrent in-process observations serialize and preserve the highest state on disk', async () => {
  const home = await discoveryHome();
  const run = await discoveryRun();
  try {
    const results = await Promise.all([
      home.state.observe(run.known),
      home.state.observe({
        ...run.known,
        presence: { ...run.known.presence!, sequence: 3 },
      }),
    ]);
    assert.equal(results.includes(true), true);
    const state = await buyerDiscoveryState(home.environment);
    assert.equal(await state.observe(run.known), false);
  } finally {
    await run.wire.close();
    await home.close();
  }
});

void test('a zero catalog sequence is rejected by the protocol before replay state changes', async () => {
  const home = await discoveryHome();
  const run = await discoveryRun();
  try {
    await assert.rejects(
      home.state.observe({
        ...run.known,
        catalog: { ...run.catalog, sequence: 0 },
        presence: { ...run.known.presence!, sequence: 1 },
      }),
      { code: CONTROL_CODES.INVALID },
    );
    assert.equal(
      home.state.eligible(run.config.sellers, run.context.now()).length,
      0,
    );
  } finally {
    await run.wire.close();
    await home.close();
  }
});

void test('permissive replay files and a foreign record namespace fail closed', async () => {
  const home = await discoveryHome();
  const run = await discoveryRun();
  try {
    await home.state.observe(run.known);
    const path = join(
      homeLayout(home.environment).roles.buyer,
      BUYER_DISCOVERY.stateFile,
    );
    await chmod(path, 0o644);
    await assert.rejects(buyerDiscoveryState(home.environment), {
      code: BUYER_SELECTION_CODES.DISCOVERY_STATE,
    });
    await chmod(path, 0o600);
    const value: unknown = JSON.parse(await readFile(path, 'utf8'));
    await writeFile(
      path,
      JSON.stringify({ ...(value as object), recordVersion: 1 }),
    );
    await assert.rejects(buyerDiscoveryState(home.environment), {
      code: BUYER_SELECTION_CODES.DISCOVERY_STATE,
    });
  } finally {
    await run.wire.close();
    await home.close();
  }
});

void test('a replay file disappearing while open cannot silently reset accepted high-water state', async () => {
  const home = await discoveryHome();
  const run = await discoveryRun();
  try {
    await home.state.observe(run.known);
    await rm(
      join(homeLayout(home.environment).roles.buyer, BUYER_DISCOVERY.stateFile),
    );
    await assert.rejects(home.state.observe(run.known), {
      code: BUYER_SELECTION_CODES.DISCOVERY_STATE,
    });
  } finally {
    await run.wire.close();
    await home.close();
  }
});
