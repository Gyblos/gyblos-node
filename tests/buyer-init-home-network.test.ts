import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import test from 'node:test';

import {
  type HomeEnvironment,
  ROLE_FILES,
  rolePathIn,
} from '@gyblos/config';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import {
  buyerHomeNetwork,
  BuyerInitError,
  checkBuyerHome,
} from '@gyblos/node/buyer-init';
import { BUYER_INIT_CODES } from '@gyblos/node/buyer-init-constants';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { buyer } from './support/buyer-cli-json';
import { home, role } from './support/buyer-init';

async function writeRole(environment: HomeEnvironment) {
  const path = rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.roleConfig);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, JSON.stringify(role()));
}

void test('a buyer home reports the network of its role mint, and none before a role exists', async () => {
  const fixture = await home();
  try {
    assert.equal(await buyerHomeNetwork(fixture.environment), undefined);
    await writeRole(fixture.environment);
    assert.equal(
      await buyerHomeNetwork(fixture.environment),
      SOLANA_NETWORKS.DEVNET,
    );
  } finally {
    await rm(fixture.directory, { recursive: true, force: true });
  }
});

void test('preflight refuses a devnet home for mainnet and accepts it for devnet', async () => {
  const fixture = await home();
  try {
    assert.deepEqual(
      await checkBuyerHome(fixture.environment, SOLANA_NETWORKS.MAINNET),
      { path: fixture.path, exists: false },
    );
    await writeRole(fixture.environment);
    await assert.rejects(
      checkBuyerHome(fixture.environment, SOLANA_NETWORKS.MAINNET),
      (error: unknown) =>
        error instanceof BuyerInitError &&
        error.code === BUYER_INIT_CODES.NETWORK_CHANGE,
    );
    assert.deepEqual(
      await checkBuyerHome(fixture.environment, SOLANA_NETWORKS.DEVNET),
      { path: fixture.path, exists: false },
    );
  } finally {
    await rm(fixture.directory, { recursive: true, force: true });
  }
});

void test('buyer init --json refuses a devnet home without --network, with the code in its detail', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await writeRole(fixture.environment);
  const result = buyer(fixture.environment, ['init', '--json']);
  assert.equal(result.status, 1, result.stdout);
  const document = JSON.parse(result.stdout) as {
    ok: boolean;
    detail: { code: string };
  };
  assert.equal(document.ok, false);
  assert.equal(document.detail.code, BUYER_INIT_CODES.NETWORK_CHANGE);
  assert.equal(result.stdout.includes(fixture.directory), false);
});
