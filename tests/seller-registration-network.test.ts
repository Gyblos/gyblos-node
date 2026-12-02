import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { generateKeyPairSigner } from '@solana/kit';

import { SOLANA_CHAINS } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { verifyPreparedOwnerRegistration } from '@gyblos/identity';
import { identityRegistry } from '@gyblos/identity/registry';
import { loadRole, setupRole } from '@gyblos/node/roles';
import { sellerRegistrationOperations } from '@gyblos/node/seller-registration';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { startFakeRpc } from './support/identity-rpc-fake';

const MAINNET = identityRegistry(SOLANA_CHAINS.mainnet);
const BALANCE = 100_000_000;
const RENT = 12_504_640;
const FEE = 20_000;

void test('seller registration reads and builds in the 8004 registry of the configured network', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-registration-network-'));
  const previous = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = home;
  const fake = await startFakeRpc(new Map(), {
    ownerBalance: BALANCE,
    ownerAfterProbe: BALANCE - RENT - FEE,
    fee: FEE,
  });
  t.after(async () => {
    await fake.close();
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
    await rm(home, { recursive: true, force: true });
  });
  await setupRole({ role: P2P_ROLES.SELLER, mint: SOLANA_CHAINS.mainnet.usdc });
  const role = await loadRole(P2P_ROLES.SELLER);
  assert.ok(role.role === P2P_ROLES.SELLER);
  const operations = sellerRegistrationOperations({
    rpc: fake.rpc,
    environment: { GYBLOS_HOME: home },
    role,
    network: SOLANA_NETWORKS.MAINNET,
  });
  assert.equal(await operations.lookup(), undefined);
  const asset = await generateKeyPairSigner();
  await assert.rejects(operations.build(asset));
  fake.state.genesisHash = MAINNET.genesis;
  assert.equal(await operations.lookup(), false);
  assert.ok(
    fake.state.configs.some(
      (call) =>
        call.method === 'getProgramAccounts' &&
        call.params[0] === MAINNET.program,
    ),
  );
  const draft = await operations.build(asset);
  const prepared = await draft.sign();
  await verifyPreparedOwnerRegistration(
    prepared,
    { owner: role.owner, asset: asset.address, nodeId: role.nodeId },
    MAINNET,
  );
});
