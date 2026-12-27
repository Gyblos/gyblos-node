import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { after, test } from 'node:test';

import {
  FILE_MODES,
  homeLayout,
  ROLE_FILES,
  ROLE_KEY_FILES,
} from '@gyblos/config';
import { MAINNET_USDC } from '@gyblos/config/network';
import { NODE_KEY_BYTES } from '@gyblos/node/constants';
import { signingBytes, verify } from '@gyblos/protocol';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { withHome } from './support/cut-process';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === '@number0/iroh')
      throw Error('Native Iroh binding unavailable');
    return next(name, context);
  },
});
after(() => hooks.deregister());

const seed = Array.from({ length: NODE_KEY_BYTES }, (_, index) => index);
const expected =
  '03a107bff3ce10be1d70dd18e74bc09967e4d6309ba50d5f1ddc8664125531b8';

async function withRoles(
  run: (roles: typeof import('@gyblos/node/roles')) => Promise<void>,
) {
  const roles = await import('@gyblos/node/roles');
  const previous = process.env.GYBLOS_HOME;
  const cwd = process.cwd();
  await withHome(async (home) => {
    process.chdir(home);
    process.env.GYBLOS_HOME = join(home, 'roles');
    try {
      await run(roles);
    } finally {
      process.chdir(cwd);
      if (previous === undefined) delete process.env.GYBLOS_HOME;
      else process.env.GYBLOS_HOME = previous;
    }
  });
}

void test('merchant startup imports without the native Iroh binding', async () => {
  await import('@gyblos/gateway/merchant-main');
});

void test('role setup preserves the original Iroh node ID, seed file and detached signatures without Iroh', () =>
  withRoles(async ({ setupRole, nodeKeySigner, nodeSecret, rolePath }) => {
    const role = P2P_ROLES.BUYER;
    const path = rolePath(role, ROLE_FILES.nodeKey);
    const text = JSON.stringify(seed);
    await mkdir(homeLayout(process.env).roles.buyer, {
      recursive: true,
      mode: FILE_MODES.privateDirectory,
    });
    await writeFile(path, text, { mode: FILE_MODES.privateFile });
    const options = { role, mint: MAINNET_USDC };
    const buyer = await setupRole(options);
    assert.equal(buyer.nodeId, expected);
    assert.deepEqual(await setupRole(options), buyer);
    assert.deepEqual(await nodeSecret(role), seed);
    assert.equal(await readFile(path, 'utf8'), text);
    const sign = await nodeKeySigner(role);
    const domain = 'synthetic identity';
    const payload = { nodeId: buyer.nodeId };
    const signature = await sign(signingBytes(domain, payload));
    assert.ok(
      await verify(
        domain,
        payload,
        Buffer.from(expected, 'hex'),
        Uint8Array.from(signature),
      ),
    );
  }));

void test('new wallet-free buyers and paid sellers retain distinct role identities without a native transport', () =>
  withRoles(async ({ setupRole, nodeSecret, rolePath, roleSigner }) => {
    const buyer = await setupRole({
      role: P2P_ROLES.BUYER,
      mint: MAINNET_USDC,
      walletFree: true,
    });
    const seller = await setupRole({
      role: P2P_ROLES.SELLER,
      mint: MAINNET_USDC,
    });
    assert.equal(existsSync(rolePath(buyer.role, ROLE_KEY_FILES.buyer)), false);
    assert.notEqual(seller.nodeId, buyer.nodeId);
    for (const config of [buyer, seller]) {
      assert.match(config.nodeId, /^[a-f0-9]{64}$/);
      assert.equal((await nodeSecret(config.role)).length, NODE_KEY_BYTES);
      assert.deepEqual(
        await setupRole({ role: config.role, mint: MAINNET_USDC }),
        config,
      );
    }
    assert.ok(seller.role === P2P_ROLES.SELLER);
    assert.equal(
      (await roleSigner(seller.role, 'owner')).address,
      seller.payTo,
    );
    await assert.rejects(roleSigner(seller.role, 'buyer'), /Cross-role/);
  }));

void test('a payout which is the node key is still refused before creating payment keys', () =>
  withRoles(async ({ setupRole, rolePath }) => {
    const role = P2P_ROLES.SELLER;
    const directory = homeLayout(process.env).roles.seller;
    await mkdir(directory, {
      recursive: true,
      mode: FILE_MODES.privateDirectory,
    });
    const bytes = [...seed, ...Buffer.from(expected, 'hex')];
    await writeFile(rolePath(role, ROLE_FILES.nodeKey), JSON.stringify(seed), {
      mode: FILE_MODES.privateFile,
    });
    await writeFile(
      rolePath(role, ROLE_KEY_FILES.owner),
      JSON.stringify(bytes),
      { mode: FILE_MODES.privateFile },
    );
    await assert.rejects(
      setupRole({ role, mint: MAINNET_USDC }),
      /Payout cannot be the hot node key/,
    );
    assert.equal(existsSync(rolePath(role, ROLE_KEY_FILES.authorizer)), false);
    assert.equal(existsSync(rolePath(role, ROLE_KEY_FILES.facilitator)), false);
    assert.equal(existsSync(rolePath(role, ROLE_FILES.roleConfig)), false);
  }));
