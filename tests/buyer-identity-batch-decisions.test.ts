import assert from 'node:assert/strict';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { getAddressEncoder } from '@solana/kit';

import { buyerIdentityVerification } from '@gyblos/buyer/identity';
import { homeLayout, ROLE_FILES } from '@gyblos/config/home';
import { IDENTITY_STATE } from '@gyblos/node/constants';
import { openBuyerIdentityVerifier } from '@gyblos/node/identity-verifier';
import { canonicalJson } from '@gyblos/protocol';

import { discoveryHome } from './support/buyer-discovery';
import { addClaimant, type SyntheticChain } from './support/identity-accounts';
import { fixedSigner } from './support/identity-fixture';
import { startFakeRpc } from './support/identity-rpc-fake';

async function nodeIdOf(seed: number) {
  const signer = await fixedSigner(seed);
  const bytes = getAddressEncoder().encode(signer.address);
  return { signer, nodeId: Buffer.from(bytes).toString('hex') };
}

void test('the batch verifier reports each committed decision in order, and a cancel keeps the decisions made', async (t) => {
  const home = await discoveryHome();
  t.after(home.close);
  const registered = await nodeIdOf(61);
  const unregistered = await nodeIdOf(62);
  const owner = (await fixedSigner(63)).address;
  const chain: SyntheticChain = new Map();
  await addClaimant(chain, {
    node: registered.signer,
    owner,
    asset: (await fixedSigner(64)).address,
    sequence: 1n,
  });
  const rpc = await startFakeRpc(chain);
  t.after(() => rpc.close());
  const verifier = await openBuyerIdentityVerifier(
    { GYBLOS_HOME: await realpath(home.directory) },
    rpc.rpc,
  );
  const { verifyIdentities } = buyerIdentityVerification(verifier);
  const seller = (nodeId: string) => ({
    owner,
    nodeId,
    relayUrl: null,
    directAddresses: [],
  });
  const sellers = [seller(registered.nodeId), seller(unregistered.nodeId)];
  const decided: boolean[] = [];
  const trusted = await verifyIdentities(sellers, undefined, async (ok) => {
    decided.push(ok);
  });
  assert.deepEqual(trusted, [true, false]);
  assert.deepEqual(decided, [true, false]);
  const controller = new AbortController();
  const kept: boolean[] = [];
  await assert.rejects(
    verifyIdentities(sellers, controller.signal, async (ok) => {
      kept.push(ok);
      controller.abort();
    }),
  );
  assert.deepEqual(kept, [true]);
});

void test('a cached seller evicted earlier in the same batch is read from the registry again', async (t) => {
  const home = await discoveryHome();
  t.after(home.close);
  const ada = await nodeIdOf(71);
  const newcomer = await nodeIdOf(72);
  const owner = (await fixedSigner(73)).address;
  const chain: SyntheticChain = new Map();
  const adaAccounts = await addClaimant(chain, {
    node: ada.signer,
    owner,
    asset: (await fixedSigner(74)).address,
    sequence: 1n,
  });
  const newcomerAsset = (await fixedSigner(75)).address;
  await addClaimant(chain, {
    node: newcomer.signer,
    owner,
    asset: newcomerAsset,
    sequence: 1n,
  });
  const rpc = await startFakeRpc(chain);
  t.after(() => rpc.close());
  const environment = { GYBLOS_HOME: await realpath(home.directory) };
  const verifier = await openBuyerIdentityVerifier(environment, rpc.rpc, {
    configuredNodeIds: [],
  });
  const subject = (nodeId: string) => ({ nodeId, owner });
  assert.equal((await verifier.verify(subject(ada.nodeId))).ok, true);
  const file = join(
    homeLayout(environment).roles.buyer,
    ROLE_FILES.identityState,
  );
  const saved = JSON.parse(await readFile(file, 'utf8'));
  const [row] = saved.rows;
  const filler = (n: number) => (n + 1).toString(16).padStart(64, '0');
  saved.rows = [
    row,
    ...Array.from({ length: IDENTITY_STATE.maxRows - 1 }, (_, n) => ({
      ...row,
      binding: { ...row.binding, nodeId: filler(n) },
    })),
  ];
  await writeFile(file, canonicalJson(saved), { mode: 0o600 });
  for (const address of Object.values(adaAccounts)) chain.delete(address);
  rpc.state.delayForCall = (method, wire) =>
    method === 'getMultipleAccounts' && wire.includes(newcomerAsset) ? 60 : 0;
  const decisions = await verifier.verifyBatch?.([
    subject(newcomer.nodeId),
    subject(ada.nodeId),
  ]);
  assert.deepEqual(
    decisions?.map((decision) => decision.ok),
    [true, false],
  );
  const kept = (
    JSON.parse(await readFile(file, 'utf8')) as {
      rows: { binding: { nodeId: string } }[];
    }
  ).rows.map((item) => item.binding.nodeId);
  assert.ok(kept.includes(filler(0)), 'an unrelated row was evicted');
});
