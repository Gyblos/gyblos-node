import assert from 'node:assert/strict';
import { readFile, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { BUYER_DISCOVERY } from '@gyblos/buyer/constants';
import { buyerSelection, startFreeBuyer } from '@gyblos/buyer/free-startup';
import { homeLayout, ROLE_FILES } from '@gyblos/config/home';
import { startupFailure } from '@gyblos/node-app/buyer-free-main';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { setupRole } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { PROCESS_LOCK } from '@gyblos/runtime/constants';

import { writeBuyerConfig } from './support/buyer-config';
import { discoveryHome, discoveryRun } from './support/buyer-discovery';
import {
  abandonedLocks,
  deadOwner,
  leaveLock,
  otherHostOwner,
} from './support/left-lock';
import { NATIVE_CAPABILITY } from './support/native-runtime';
import { SETUP_MINT } from './support/role-setups';

const LOCKS = [BUYER_DISCOVERY.lockFile, ROLE_FILES.identityStateLock];

async function configuredHome(t: test.TestContext, free = false) {
  const home = await discoveryHome();
  const run = await discoveryRun(free);
  const previous = process.env.GYBLOS_HOME;
  const environment = {
    GYBLOS_HOME: await realpath(home.environment.GYBLOS_HOME),
  };
  process.env.GYBLOS_HOME = environment.GYBLOS_HOME;
  t.after(async () => {
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
    await run.wire.close();
    await home.close();
  });
  const directory = homeLayout(environment).roles.buyer;
  await writeBuyerConfig(join(directory, 'config.toml'), {
    ...run.config,
    identity: { rpcUrl: 'https://rpc.example.org/' },
  });
  return { directory, environment };
}

void test('a lock another computer may hold stops the buyer at start and says what to do', async (t) => {
  const { directory, environment } = await configuredHome(t);
  for (const file of LOCKS) {
    const path = join(directory, file);
    await leaveLock(path, otherHostOwner);
    const error: unknown = await buyerSelection().then(
      () => undefined,
      (reason: unknown) => reason,
    );
    assert.equal(
      (error as { code?: string }).code,
      NODE_ERROR_CODES.BUYER_RUNTIME_UNAVAILABLE,
    );
    const failure = await startupFailure(error, environment);
    assert.equal(
      failure.message,
      `The lock file \`${file}\` of the buyer home could not be taken. Another buyer may be using this home, perhaps on another computer, or an earlier one ended without cleaning up. Stop every buyer that uses this home and run this command again. If it still fails, ask in the Gyblos Telegram group (t.me/gyblos) before deleting anything.`,
    );
    assert.equal(await readFile(path, 'utf8'), otherHostOwner);
    await rm(path);
  }
});

void test('locks nobody can be using do not stop the buyer at start', async (t) => {
  const { directory } = await configuredHome(t);
  for (const { leave } of abandonedLocks()) {
    for (const file of LOCKS) await leave(join(directory, file));
    await buyerSelection();
  }
});

void test(
  'closing or recovering a channel does not depend on the locks of the seller search',
  { skip: NATIVE_CAPABILITY.bindingSkip },
  async (t) => {
    const { directory } = await configuredHome(t, true);
    await setupRole({ role: P2P_ROLES.BUYER, mint: SETUP_MINT });
    for (const file of LOCKS)
      await leaveLock(join(directory, file), otherHostOwner);
    await assert.rejects(
      startFreeBuyer({
        recoveryOnly: true,
        port: 0,
        bind: async () => {
          throw new Error('reached the connection');
        },
      }),
      /reached the connection/,
    );
  },
);

void test('a dead lock whose old takeover guard cannot be judged stops the buyer at start', async (t) => {
  const { directory } = await configuredHome(t);
  for (const file of LOCKS) {
    const path = join(directory, file);
    const guard = path + PROCESS_LOCK.guardSuffix;
    await leaveLock(path, deadOwner());
    await leaveLock(guard, otherHostOwner);
    await assert.rejects(buyerSelection(), {
      code: NODE_ERROR_CODES.BUYER_RUNTIME_UNAVAILABLE,
    });
    await rm(path);
    await buyerSelection();
    await rm(guard);
  }
});
