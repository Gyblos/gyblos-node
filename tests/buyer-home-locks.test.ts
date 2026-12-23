import assert from 'node:assert/strict';
import { readFile, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { BUYER_DISCOVERY } from '@gyblos/buyer/constants';
import { buyerSelection } from '@gyblos/buyer/free-startup';
import { homeLayout, ROLE_FILES } from '@gyblos/config/home';
import { startupFailure } from '@gyblos/node-app/buyer-free-main';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';

import { writeBuyerConfig } from './support/buyer-config';
import { discoveryHome, discoveryRun } from './support/buyer-discovery';
import { abandonedLocks, leaveLock, otherHostOwner } from './support/left-lock';

const LOCKS = [BUYER_DISCOVERY.lockFile, ROLE_FILES.identityStateLock];

async function configuredHome(t: test.TestContext) {
  const home = await discoveryHome();
  const run = await discoveryRun();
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
