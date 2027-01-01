import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import type { Endpoint } from '@number0/iroh';
import { getAddressEncoder } from '@solana/kit';

import { discoverBuyerSellers } from '@gyblos/buyer/discovery';
import { freeBuyerDependencies } from '@gyblos/buyer/free-selection';
import { buyerIdentityVerification } from '@gyblos/buyer/identity';
import { IDENTITY_POLICY_CODES } from '@gyblos/core/identity-policy';
import { openBuyerIdentityVerifier } from '@gyblos/node/identity-verifier';
import { primaryRelayUrl } from '@gyblos/transport-iroh/endpoint';

import {
  discoveryHome,
  discoveryResponse,
  discoveryRun,
} from './support/buyer-discovery';
import { addClaimant, type SyntheticChain } from './support/identity-accounts';
import { fixedSigner } from './support/identity-fixture';
import { startFakeRpc } from './support/identity-rpc-fake';

const FAILED = 'getGenesisHash';

async function firstAttempt(attempts: () => number) {
  for (let tries = 0; attempts() === 0 && tries < 1000; tries++) await delay(5);
  assert.equal(attempts(), 1);
}

async function registered(t: TestContext) {
  const home = await discoveryHome();
  t.after(home.close);
  const node = await fixedSigner(81);
  const owner = (await fixedSigner(82)).address;
  const chain: SyntheticChain = new Map();
  await addClaimant(chain, {
    node,
    owner,
    asset: (await fixedSigner(83)).address,
    sequence: 1n,
  });
  const rpc = await startFakeRpc(chain);
  t.after(() => rpc.close());
  const verifier = await openBuyerIdentityVerifier(
    { GYBLOS_HOME: await realpath(home.directory) },
    rpc.rpc,
  );
  const nodeId = Buffer.from(getAddressEncoder().encode(node.address)).toString(
    'hex',
  );
  const attempts = () =>
    rpc.state.calls.filter((method) => method === FAILED).length;
  return { rpc, verifier, owner, nodeId, attempts };
}

void test('an identity read the network did not answer is tried again', async (t) => {
  const { rpc, verifier, owner, nodeId, attempts } = await registered(t);
  rpc.state.failingMethods.add(FAILED);
  const pending = verifier.verify({ nodeId, owner });
  await firstAttempt(attempts);
  rpc.state.failingMethods.clear();
  assert.equal((await pending).ok, true);
  assert.equal(attempts(), 2);
});

void test('an identity the network keeps failing to answer stays refused after a few tries', async (t) => {
  const { rpc, verifier, owner, nodeId, attempts } = await registered(t);
  rpc.state.failingMethods.add(FAILED);
  const verification = buyerIdentityVerification(verifier);
  const seller = { owner, nodeId, relayUrl: null, directAddresses: [] };
  assert.equal(await verification.verifyIdentity(seller), false);
  assert.equal(attempts(), 3);
  assert.deepEqual([...verification.unanswered], [nodeId]);
  rpc.state.failingMethods.clear();
  assert.equal(await verification.verifyIdentity(seller), true);
  assert.deepEqual([...verification.unanswered], []);
});

void test('a denied identity is read once and is not an unanswered one', async (t) => {
  const { verifier, nodeId, attempts } = await registered(t);
  const other = (await fixedSigner(84)).address;
  const seller = { owner: other, nodeId, relayUrl: null, directAddresses: [] };
  const decision = await verifier.verify(seller);
  assert.ok(!decision.ok);
  assert.equal(decision.code, IDENTITY_POLICY_CODES.OWNER_MISMATCH);
  assert.equal(attempts(), 1);
  const verification = buyerIdentityVerification(verifier);
  assert.deepEqual(await verification.verifyIdentities([seller]), [false]);
  assert.deepEqual([...verification.unanswered], []);
});

void test('one selection shares its identity tries, so an outage does not add up seller by seller', async (t) => {
  const { rpc, verifier, owner, nodeId, attempts } = await registered(t);
  rpc.state.failingMethods.add(FAILED);
  const { verifyIdentity } = buyerIdentityVerification(verifier);
  const seller = { owner, nodeId, relayUrl: null, directAddresses: [] };
  const started = performance.now();
  for (let index = 0; index < 8; index++)
    assert.equal(await verifyIdentity(seller), false);
  assert.ok(performance.now() - started < 5000);
  assert.ok(attempts() < 14, String(attempts()));
});

void test('a cancelled question stops trying the identity again', async (t) => {
  const { rpc, verifier, owner, nodeId, attempts } = await registered(t);
  rpc.state.failingMethods.add(FAILED);
  const controller = new AbortController();
  const pending = verifier.verify({ nodeId, owner }, controller.signal);
  await firstAttempt(attempts);
  controller.abort();
  await assert.rejects(pending);
  assert.equal(attempts(), 1);
});

for (const answered of [true, false])
  void test(`Auto ${answered ? 'remembers a denied identity' : 'does not remember an unanswered identity read as a refusal'}`, async (t) => {
    const home = await discoveryHome();
    t.after(home.close);
    const run = await discoveryRun();
    t.after(() => run.wire.close());
    const { nodeId } = run.entry.catalog.record;
    let lookups = 0;
    const discover = () =>
      discoverBuyerSellers(
        {
          ...run.config,
          sellers: [],
          identity: { rpcUrl: 'https://rpc.test' },
          discovery: { ...run.config.discovery, open: true as const },
        },
        home.state,
        {
          fetch: async () => discoveryResponse([run.entry]),
          now: run.context.now,
          openRelay: primaryRelayUrl(),
          unanswered: new Set(answered ? [] : [nodeId]),
          verifyIdentity: async () => {
            lookups++;
            return false;
          },
        },
      );
    await discover();
    await discover();
    assert.equal(lookups, answered ? 1 : 2);
  });

for (const answered of [true, false])
  void test(`listing models ${answered ? 'keeps a denied seller out of' : 'does not hide a seller from'} the next question after ${answered ? 'a denied' : 'an unanswered'} identity read`, async (t) => {
    const home = await discoveryHome();
    t.after(home.close);
    const run = await discoveryRun();
    t.after(() => run.wire.close());
    const { now } = run.context;
    const fetch = async () => discoveryResponse([run.entry]);
    const config = {
      ...run.config,
      sellers: [],
      identity: { rpcUrl: 'https://rpc.test' },
      discovery: {
        ...run.config.discovery,
        open: true as const,
        paidAuto: true as const,
      },
    };
    let lookups = 0;
    const listing = freeBuyerDependencies(
      {
        config,
        stats: { rows: new Map(), save: async () => {} },
        discovery: home.state,
        identity: {
          verify: async () => {
            lookups++;
            return {
              ok: false,
              code: answered
                ? IDENTITY_POLICY_CODES.OWNER_MISMATCH
                : IDENTITY_POLICY_CODES.UNAVAILABLE,
            };
          },
        },
      },
      {
        endpoint: {} as Endpoint,
        buyer: run.request.params.buyer,
        relayOnly: true,
        now,
        fetch,
      },
    );
    const { selection, maxTokens } = config.request;
    const signal = new AbortController().signal;
    await listing.contextTokens!({ selection, maxTokens }, signal);
    assert.equal(lookups, 1);
    const question = await discoverBuyerSellers(config, home.state, {
      fetch,
      now,
      openRelay: primaryRelayUrl(),
      verifyIdentity: async () => true,
    });
    assert.equal(question.sellers.length, answered ? 0 : 1);
  });
