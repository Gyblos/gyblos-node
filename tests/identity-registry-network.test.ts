import assert from 'node:assert/strict';
import test from 'node:test';

import { generateKeyPairSigner, type ReadonlyUint8Array } from '@solana/kit';

import { SOLANA_CHAINS } from '@gyblos/config/chain';
import {
  IDENTITY_LOOKUP_FAILURES,
  IDENTITY_LOOKUP_KINDS,
} from '@gyblos/core/constants';
import {
  buildOwnerRegistration,
  IDENTITY_ERROR_CODES,
  prepareOwnerRegistration,
  verifyPreparedOwnerRegistration,
} from '@gyblos/identity';
import { decodeBindingValue, verifyNodeBinding } from '@gyblos/identity/codec';
import { PROGRAMS, REGISTRATION_DEFAULTS } from '@gyblos/identity/constants';
import {
  DEVNET_IDENTITY_REGISTRY,
  identityRegistry,
  MAINNET_IDENTITY_REGISTRY,
} from '@gyblos/identity/registry';
import { readRegistryIdentity } from '@gyblos/identity/resolution';

import { fixedSigner } from './support/identity-fixture';
import { startFakeRpc } from './support/identity-rpc-fake';

const MAINNET = identityRegistry(SOLANA_CHAINS.mainnet);
const BALANCE = 100_000_000;
const RENT = 12_504_640;
const FEE = 20_000;

async function mainnetRpc() {
  const fake = await startFakeRpc(new Map(), {
    ownerBalance: BALANCE,
    ownerAfterProbe: BALANCE - RENT - FEE,
    fee: FEE,
  });
  fake.state.genesisHash = MAINNET.genesis;
  return fake;
}

function bindingOf(data: ReadonlyUint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const keyLength = view.getUint32(24, true);
  const valueLengthOffset = 28 + keyLength;
  const valueLength = view.getUint32(valueLengthOffset, true);
  return decodeBindingValue(
    data.subarray(valueLengthOffset + 4, valueLengthOffset + 4 + valueLength),
  );
}

void test('the devnet registry stays the default and mainnet has its own accounts', () => {
  assert.deepEqual(DEVNET_IDENTITY_REGISTRY, {
    network: SOLANA_CHAINS.devnet.caip2,
    genesis: SOLANA_CHAINS.devnet.genesis,
    ...SOLANA_CHAINS.devnet.identityRegistry,
  });
  assert.equal(
    DEVNET_IDENTITY_REGISTRY.program,
    DEVNET_IDENTITY_REGISTRY.program,
  );
  assert.deepEqual(MAINNET, {
    network: SOLANA_CHAINS.mainnet.caip2,
    genesis: SOLANA_CHAINS.mainnet.genesis,
    ...SOLANA_CHAINS.mainnet.identityRegistry,
  });
});

void test('a mainnet registration writes to the mainnet 8004 program and binds to it', async (t) => {
  const fake = await mainnetRpc();
  t.after(fake.close);
  const owner = await generateKeyPairSigner();
  const asset = await generateKeyPairSigner();
  const built = await buildOwnerRegistration({
    rpc: fake.rpc,
    owner,
    asset,
    node: await fixedSigner(1),
    agentUri: REGISTRATION_DEFAULTS.agentUri,
    bindingSequence: 1n,
    registry: MAINNET,
  });
  const [register, metadata, proof, wallet] = built.message.instructions;
  assert.deepEqual(
    [register, metadata, proof, wallet].map((item) => item?.programAddress),
    [MAINNET.program, MAINNET.program, PROGRAMS.ed25519, MAINNET.program],
  );
  const accounts = register?.accounts?.map((meta) => meta.address) ?? [];
  for (const account of [
    MAINNET.rootConfig,
    MAINNET.registryConfig,
    MAINNET.collection,
  ])
    assert.ok(accounts.includes(account));
  for (const account of [
    DEVNET_IDENTITY_REGISTRY.rootConfig,
    DEVNET_IDENTITY_REGISTRY.registryConfig,
    DEVNET_IDENTITY_REGISTRY.collection,
  ])
    assert.equal(accounts.includes(account), false);
  assert.ok(metadata?.data);
  const binding = bindingOf(metadata.data);
  assert.equal(
    await verifyNodeBinding(
      binding,
      asset.address,
      owner.address,
      MAINNET.program,
    ),
    true,
  );
  assert.equal(
    await verifyNodeBinding(binding, asset.address, owner.address),
    false,
  );
  const prepared = await prepareOwnerRegistration(built);
  const expected = {
    owner: owner.address,
    asset: asset.address,
    nodeId: built.nodeId,
  };
  await verifyPreparedOwnerRegistration(prepared, expected, MAINNET);
  await assert.rejects(verifyPreparedOwnerRegistration(prepared, expected), {
    code: IDENTITY_ERROR_CODES.INPUT_INVALID,
  });
});

void test('registration refuses an RPC that serves the other network', async (t) => {
  const fake = await mainnetRpc();
  t.after(fake.close);
  const input = {
    rpc: fake.rpc,
    owner: await generateKeyPairSigner(),
    asset: await generateKeyPairSigner(),
    node: await fixedSigner(1),
    agentUri: 'https://gyblos.com/n.json',
    bindingSequence: 1n,
  };
  await assert.rejects(buildOwnerRegistration(input), {
    code: IDENTITY_ERROR_CODES.NETWORK_MISMATCH,
  });
  fake.state.genesisHash = DEVNET_IDENTITY_REGISTRY.genesis;
  await assert.rejects(
    buildOwnerRegistration({ ...input, registry: MAINNET }),
    {
      code: IDENTITY_ERROR_CODES.NETWORK_MISMATCH,
    },
  );
});

void test('the registry reader resolves only on the chain of its registry', async (t) => {
  const fake = await startFakeRpc(new Map());
  t.after(fake.close);
  const nodeId = '12'.repeat(32);
  const lookup = await readRegistryIdentity(fake.rpc, nodeId, {
    registry: MAINNET,
  });
  assert.deepEqual(
    lookup.kind === IDENTITY_LOOKUP_KINDS.UNAVAILABLE && lookup.reason,
    IDENTITY_LOOKUP_FAILURES.NETWORK,
  );
  assert.deepEqual(lookup.scope, {
    network: MAINNET.network,
    program: MAINNET.program,
    collection: MAINNET.collection,
  });
  fake.state.genesisHash = MAINNET.genesis;
  const missing = await readRegistryIdentity(fake.rpc, nodeId, {
    registry: MAINNET,
  });
  assert.equal(missing.kind, IDENTITY_LOOKUP_KINDS.MISSING);
  assert.ok(
    fake.state.configs.some(
      (call) =>
        call.method === 'getProgramAccounts' &&
        call.params[0] === MAINNET.program,
    ),
  );
});

void test('the Worker-safe mainnet identity registry matches the mainnet chain facts', () => {
  assert.deepEqual(MAINNET_IDENTITY_REGISTRY, MAINNET);
});
