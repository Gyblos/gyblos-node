import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import test from 'node:test';

import { getAddressEncoder } from '@solana/kit';

import { buyerIdentityVerification } from '@gyblos/buyer/identity';
import { openBuyerIdentityVerifier } from '@gyblos/node/identity-verifier';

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
