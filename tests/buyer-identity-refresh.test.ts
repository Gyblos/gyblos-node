import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import test from 'node:test';

import { getAddressEncoder } from '@solana/kit';

import { openBuyerIdentityVerifier } from '@gyblos/node/identity-verifier';

import { discoveryHome } from './support/buyer-discovery';
import { addClaimant, type SyntheticChain } from './support/identity-accounts';
import { fixedSigner } from './support/identity-fixture';
import { startFakeRpc } from './support/identity-rpc-fake';

async function fixture(t: test.TestContext, freshLookupMs?: number) {
  const home = await discoveryHome();
  const node = await fixedSigner(61);
  const owner = (await fixedSigner(62)).address;
  const asset = (await fixedSigner(63)).address;
  const nodeId = Buffer.from(getAddressEncoder().encode(node.address)).toString(
    'hex',
  );
  const chain: SyntheticChain = new Map();
  const accounts = await addClaimant(chain, {
    node,
    owner,
    asset,
    sequence: 1n,
  });
  const rpc = await startFakeRpc(chain);
  t.after(async () => {
    await rpc.close();
    await home.close();
  });
  let elapsed = 0;
  const verifier = await openBuyerIdentityVerifier(
    { GYBLOS_HOME: await realpath(home.directory) },
    rpc.rpc,
    undefined,
    {
      now: () => 1_000_000 + elapsed,
      monotonicNow: () => elapsed,
      ...(freshLookupMs === undefined ? {} : { freshLookupMs }),
    },
  );
  return {
    chain,
    accounts,
    async rebind(nextOwner: string) {
      await addClaimant(chain, {
        node,
        owner: nextOwner as typeof owner,
        asset,
        sequence: 1n,
      });
    },
    verifier,
    subject: { nodeId, owner },
    reads: () => rpc.state.calls.length,
    outage() {
      for (const method of rpc.state.calls)
        rpc.state.failingMethods.add(method);
    },
    at(ms: number) {
      elapsed = ms;
    },
  };
}

void test('a binding refreshed in its last minute keeps the next request off the registry', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.verifier.verify(f.subject)).ok, true);
  const first = f.reads();
  assert.ok(first > 0);
  f.at(180_000);
  assert.equal(await f.verifier.refresh!(f.subject), true);
  assert.equal(f.reads(), first);
  f.at(241_000);
  assert.equal(await f.verifier.refresh!(f.subject), true);
  const refreshed = f.reads();
  assert.ok(refreshed > first);
  f.at(330_000);
  assert.equal((await f.verifier.verify(f.subject)).ok, true);
  assert.equal(f.reads(), refreshed);
});

void test('a revocation found in the background blocks the next request', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.verifier.verify(f.subject)).ok, true);
  f.chain.delete(f.accounts.core);
  f.at(241_000);
  assert.equal(await f.verifier.refresh!(f.subject), false);
  const decision = await f.verifier.verify(f.subject);
  assert.equal(decision.ok, false);
  assert.equal(decision.state?.revoked, true);
});

void test('no background read when the reuse is shorter than the refresh minute', async (t) => {
  const f = await fixture(t, 30_000);
  assert.equal((await f.verifier.verify(f.subject)).ok, true);
  const first = f.reads();
  f.at(29_000);
  assert.equal(await f.verifier.refresh!(f.subject), true);
  assert.equal(f.reads(), first);
});

void test('a manually trusted seller is never read in the background', async (t) => {
  const f = await fixture(t);
  assert.equal(
    await f.verifier.refresh!({ ...f.subject, manualTrust: true }),
    true,
  );
  assert.equal(f.reads(), 0);
});

void test('a background read that fails keeps the binding for the rest of its reuse', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.verifier.verify(f.subject)).ok, true);
  f.outage();
  f.at(245_000);
  await f.verifier.refresh!(f.subject).catch(() => false);
  f.at(250_000);
  assert.equal((await f.verifier.verify(f.subject)).ok, true);
});

void test('a binding the registry refuses in the background is not reused by the next request', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.verifier.verify(f.subject)).ok, true);
  await f.rebind((await fixedSigner(64)).address);
  f.at(241_000);
  assert.equal(await f.verifier.refresh!(f.subject), false);
  const reads = f.reads();
  f.at(250_000);
  assert.equal((await f.verifier.verify(f.subject)).ok, false);
  assert.ok(f.reads() > reads);
});
