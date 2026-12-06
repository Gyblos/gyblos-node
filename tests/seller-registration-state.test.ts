// Seller registration persists its synthetic asset and signed attempt privately before sending.
// All homes in this test are temporary and no network is used.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { SOLANA_CHAINS } from '@gyblos/config/chain';
import {
  DEVNET_IDENTITY_REGISTRY,
  identityRegistry,
} from '@gyblos/identity/registry';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { openSellerRegistrationState } from '@gyblos/node/seller-registration-state';

void test('registration state is private, locked and retains one asset across restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gyb-register-state-'));
  const environment = { GYBLOS_HOME: root };
  const identity = {
    owner: '11111111111111111111111111111112',
    nodeId: '01'.repeat(32),
  };
  const key = generateKeyPairSync('ed25519').privateKey.export({
    format: 'jwk',
  });
  assert.ok(key.d && key.x);
  const secret = [
    ...Buffer.from(key.d, 'base64url'),
    ...Buffer.from(key.x, 'base64url'),
  ];
  try {
    const state = await openSellerRegistrationState(
      environment,
      identity,
      DEVNET_IDENTITY_REGISTRY,
    );
    assert.ok(state);
    assert.equal(await state.read(), undefined);
    await state.create(secret);
    await assert.rejects(
      openSellerRegistrationState(
        environment,
        identity,
        DEVNET_IDENTITY_REGISTRY,
      ),
    );
    const path = join(root, 'seller', 'registration-8004-v1.json');
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    await state.close();
    const reopened = await openSellerRegistrationState(
      environment,
      identity,
      DEVNET_IDENTITY_REGISTRY,
    );
    assert.deepEqual((await reopened.read())?.assetSecret, secret);
    await assert.rejects(reopened.create(secret));
    await reopened.close();
    const foreign = await openSellerRegistrationState(
      environment,
      {
        ...identity,
        nodeId: '02'.repeat(32),
      },
      DEVNET_IDENTITY_REGISTRY,
    );
    await assert.rejects(foreign.read());
    await foreign.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

void test('registration state opens for the mainnet registry and refuses a registry of no configured network', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gyb-register-networks-'));
  const environment = { GYBLOS_HOME: root };
  const identity = {
    owner: '11111111111111111111111111111112',
    nodeId: '01'.repeat(32),
  };
  const mainnet = identityRegistry(SOLANA_CHAINS.mainnet);
  try {
    for (const registry of [
      { ...mainnet, network: 'solana:unknown' },
      { ...mainnet, collection: DEVNET_IDENTITY_REGISTRY.collection },
      { ...DEVNET_IDENTITY_REGISTRY, program: mainnet.program },
    ])
      await assert.rejects(
        openSellerRegistrationState(environment, identity, registry),
        { code: NODE_ERROR_CODES.SELLER_REGISTRATION_STATE_UNAVAILABLE },
      );
    await assert.rejects(stat(join(root, 'seller')), { code: 'ENOENT' });
    const state = await openSellerRegistrationState(
      environment,
      identity,
      mainnet,
    );
    assert.equal(await state.read(), undefined);
    const key = generateKeyPairSync('ed25519').privateKey.export({
      format: 'jwk',
    });
    assert.ok(key.d && key.x);
    const secret = [
      ...Buffer.from(key.d, 'base64url'),
      ...Buffer.from(key.x, 'base64url'),
    ];
    await state.create(secret);
    assert.deepEqual((await state.read())?.assetSecret, secret);
    await state.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
