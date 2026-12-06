// Runs configured buyer discovery/selection against a synthetic loopback registry and control seller.
// State lives in canonical temporary homes; no real registry, private content or payments.
import assert from 'node:assert/strict';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { address, getAddressDecoder } from '@solana/kit';

import {
  BUYER_SELECTION,
  BUYER_SELECTION_CODES,
} from '@gyblos/buyer/constants';
import { discoverBuyerSellers } from '@gyblos/buyer/discovery';
import {
  prepareBuyerIdentity,
  verifyBuyerIdentity,
} from '@gyblos/buyer/identity';
import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import { prepareBuyerSelection } from '@gyblos/buyer/selection-runtime';
import { homeLayout, ROLE_FILES } from '@gyblos/config/home';
import {
  IDENTITY_LOOKUP_KINDS,
  IDENTITY_POLICY_CODES,
  IDENTITY_TRUST_SOURCES,
} from '@gyblos/core/identity-policy';
import { IDENTITY_RPC_LIMITS } from '@gyblos/identity/constants';
import { DEVNET_IDENTITY_REGISTRY } from '@gyblos/identity/registry';
import {
  identityResolutionScope,
  readRegistryIdentity,
} from '@gyblos/identity/resolution';
import { BUYER_IDENTITY, IDENTITY_STATE } from '@gyblos/node/constants';
import { openBuyerIdentityVerifier } from '@gyblos/node/identity-verifier';
import { canonicalJson } from '@gyblos/protocol';

import { writeBuyerConfig } from './support/buyer-config';
import {
  discoveryHome,
  discoveryResponse,
  discoveryRun,
} from './support/buyer-discovery';
import { addClaimant, type SyntheticChain } from './support/identity-accounts';
import { fixedSigner } from './support/identity-fixture';
import { startFakeRpc } from './support/identity-rpc-fake';

async function fixture() {
  const home = await discoveryHome();
  const run = await discoveryRun();
  const environment = { GYBLOS_HOME: await realpath(home.directory) };
  const chain: SyntheticChain = new Map();
  const node = {
    address: getAddressDecoder().decode(Buffer.from(run.catalog.nodeId, 'hex')),
    signDetached: (bytes: Uint8Array) => run.nodeSigner(Uint8Array.from(bytes)),
  };
  const asset = (await fixedSigner(42)).address;
  const accounts = await addClaimant(chain, {
    owner: address(run.catalog.owner),
    asset,
    node,
    sequence: 9007199254740993n,
  });
  const rpc = await startFakeRpc(chain);
  const config = { ...run.config, identity: { rpcUrl: rpc.url } };
  await writeBuyerConfig(
    join(homeLayout(environment).roles.buyer, BUYER_SELECTION.configFile),
    config,
  );
  return {
    home,
    run,
    environment,
    chain,
    node,
    asset,
    accounts,
    rpc,
    config,
    async close() {
      await rpc.close();
      await run.wire.close();
      await home.close();
    },
  };
}
void test('configured registry buyer discovers and quotes only after independent identity proof, retaining exact sequence across restart', async () => {
  const source = await fixture();
  try {
    const prepared = await prepareBuyerSelection(source.environment);
    assert.ok(prepared?.identity && prepared.discovery);
    const check = (
      seller: (typeof source.config.sellers)[number],
      signal?: AbortSignal,
    ) => verifyBuyerIdentity(prepared.identity, seller, signal);
    const config = await discoverBuyerSellers(
      source.config,
      prepared.discovery,
      {
        fetch: async () => discoveryResponse([source.run.entry]),
        now: source.run.context.now,
        verifyIdentity: check,
      },
    );
    assert.equal(config.sellers.length, 1);
    const selected = await selectVerifiedBuyerQuote(config, {
      ...source.run.dependencies,
      verifyIdentity: check,
      observeVerified: (seller) =>
        prepared.discovery!.observe(seller, { allowOwnerChange: true }),
    });
    assert.equal(selected.ok, true);
    assert.ok(source.rpc.state.calls.length > 0);
    assert.ok(
      source.rpc.state.calls.every((method) =>
        [
          'getGenesisHash',
          'getProgramAccounts',
          'getMultipleAccounts',
        ].includes(method),
      ),
    );
    source.chain.delete(source.accounts.core);
    const restarted = await prepareBuyerSelection(source.environment);
    assert.ok(restarted?.identity);
    const denied = await restarted.identity.verify(source.config.sellers[0]!);
    assert.equal(denied.ok, false);
    assert.equal(denied.state?.binding.sequence, 9007199254740993n);
    assert.equal(denied.state?.revoked, true);
    const oldCalls = source.rpc.state.calls.length;
    const manual = await restarted.identity.verify({
      ...source.config.sellers[0]!,
      manualTrust: true,
    });
    assert.ok(manual.ok);
    assert.equal(manual.source, IDENTITY_TRUST_SOURCES.MANUAL);
    assert.equal(source.rpc.state.calls.length, oldCalls);
    assert.equal(manual.state?.revoked, true);
    await addClaimant(source.chain, {
      owner: address(source.run.catalog.owner),
      asset: source.asset,
      node: source.node,
      sequence: 9007199254740993n,
    });
    const afterManual = await openBuyerIdentityVerifier(
      source.environment,
      source.rpc.rpc,
    );
    const stale = await afterManual.verify(source.config.sellers[0]!);
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.equal(stale.code, IDENTITY_POLICY_CODES.REVOKED);
  } finally {
    await source.close();
  }
});
void test('registry outage excludes discovery without erasing state, but an explicit manual override bypasses only the lookup', async () => {
  const source = await fixture();
  try {
    let now = 1_000_000;
    const verifier = await openBuyerIdentityVerifier(
      source.environment,
      source.rpc.rpc,
      undefined,
      { now: () => now },
    );
    const seller = source.config.sellers[0]!;
    assert.equal((await verifier.verify(seller)).ok, true);
    source.rpc.state.failingMethods.add('getGenesisHash');
    // Past the reuse of the binding just read, an outage is not trust.
    now += BUYER_IDENTITY.freshLookupMs;
    const outage = await verifier.verify(seller);
    assert.equal(outage.ok, false);
    assert.equal(outage.state?.revoked, false);
    const manual = await verifier.verify({ ...seller, manualTrust: true });
    assert.ok(manual.ok);
    assert.equal(manual.source, IDENTITY_TRUST_SOURCES.MANUAL);
    const path = join(
      homeLayout(source.environment).roles.buyer,
      ROLE_FILES.identityState,
    );
    await writeFile(path, '{}', { mode: 0o600 });
    await assert.rejects(
      verifyBuyerIdentity(verifier, { ...seller, manualTrust: true }),
      { code: BUYER_SELECTION_CODES.IDENTITY_STATE },
    );
  } finally {
    await source.close();
  }
});
void test('aborted identity checks do not produce admitted trust or registry calls', async () => {
  const source = await fixture();
  try {
    const verifier = await openBuyerIdentityVerifier(
      source.environment,
      source.rpc.rpc,
    );
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      verifier.verify(source.config.sellers[0]!, controller.signal),
      { name: 'AbortError' },
    );
    assert.equal(source.rpc.state.calls.length, 0);
  } finally {
    await source.close();
  }
});

void test('configured identity trust rejects a request network outside the pinned registry profile before RPC', async () => {
  const source = await fixture();
  try {
    await assert.rejects(
      prepareBuyerIdentity(source.environment, {
        ...source.config,
        request: { ...source.config.request, network: 'solana:mainnet' },
      }),
      { code: BUYER_SELECTION_CODES.IDENTITY },
    );
    assert.equal(source.rpc.state.calls.length, 0);
  } finally {
    await source.close();
  }
});

void test('oversized RPC cannot become missing identity or erase a persisted buyer binding', async () => {
  const source = await fixture();
  try {
    let now = 1_000_000;
    const verifier = await openBuyerIdentityVerifier(
      source.environment,
      // The buyer's own bounded RPC client, as selection opens it from rpcUrl.
      source.rpc.url,
      undefined,
      { now: () => now },
    );
    const subject = source.config.sellers[0]!;
    assert.equal((await verifier.verify(subject)).ok, true);
    const path = join(
      homeLayout(source.environment).roles.buyer,
      ROLE_FILES.identityState,
    );
    const before = await readFile(path, 'utf8');
    // Past the reuse of the binding just read, the registry is read again.
    now += BUYER_IDENTITY.freshLookupMs;
    source.rpc.state.programValue = [];
    source.rpc.state.responsePadding.set(
      'getProgramAccounts',
      IDENTITY_RPC_LIMITS.maxResponseBytes + 1,
    );
    // The old standard SDK buffers and accepts this valid, padded JSON as absence.
    const legacy = await readRegistryIdentity(source.rpc.rpc, subject.nodeId);
    assert.equal(legacy.kind, IDENTITY_LOOKUP_KINDS.MISSING);
    const result = await verifier.verify(subject);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, IDENTITY_POLICY_CODES.LIMIT);
    assert.equal(result.state?.revoked, false);
    assert.equal(result.state?.binding.sequence, 9007199254740993n);
    assert.equal(await readFile(path, 'utf8'), before);
  } finally {
    await source.close();
  }
});

void test('buyer startup admits fresh identities after 64 historical floors and preserves them across restart', async () => {
  const source = await fixture();
  try {
    const configured = {
      ...source.config.sellers[0]!,
      nodeId: '0'.repeat(64),
      manualTrust: true,
    };
    const config = {
      ...source.config,
      sellers: [configured],
      discovery: { ...source.config.discovery, open: true as const },
    };
    await prepareBuyerIdentity(source.environment, config);
    const path = join(
      homeLayout(source.environment).roles.buyer,
      ROLE_FILES.identityState,
    );
    const rows = Array.from({ length: 65 }, (_, n) => ({
      binding: {
        nodeId: n.toString(16).padStart(64, '0'),
        owner: source.run.catalog.owner,
        asset: source.asset,
        sequence: '1',
      },
      revoked: false,
    }));
    const bytes = JSON.stringify({
      schemaVersion: IDENTITY_STATE.schemaVersion,
      scope: identityResolutionScope(DEVNET_IDENTITY_REGISTRY),
      rows,
    });
    // Canonical metadata is synthetic, and no payment or external RPC is possible in this fixture.
    await writeFile(path, canonicalJson(JSON.parse(bytes)), { mode: 0o600 });
    for (let attempt = 0; attempt < 2; attempt++) {
      const verifier = await prepareBuyerIdentity(source.environment, config);
      assert.ok(verifier);
      const result = await verifier.verify(source.config.sellers[0]!);
      assert.equal(result.ok, true);
      assert.equal((await verifier.verify(configured)).ok, true);
      const saved = JSON.parse(await readFile(path, 'utf8'));
      assert.equal(saved.rows.length, rows.length + 1);
    }
  } finally {
    await source.close();
  }
});

void test('a binding just read is reused for repeated checks without registry reads, until it expires', async () => {
  const source = await fixture();
  try {
    let now = 1_000_000;
    const verifier = await openBuyerIdentityVerifier(
      source.environment,
      source.rpc.rpc,
      undefined,
      { now: () => now },
    );
    const seller = source.config.sellers[0]!;
    assert.equal((await verifier.verify(seller)).ok, true);
    const reads = source.rpc.state.calls.length;
    // Several candidates and requests in a row (the rehearsal's second request) need no new reads, and
    // survive the rate limit a public RPC answers them with.
    source.rpc.state.failingMethods.add('getGenesisHash');
    for (let index = 0; index < 4; index++) {
      now += BUYER_IDENTITY.freshLookupMs / 8;
      assert.equal((await verifier.verify(seller)).ok, true);
    }
    assert.equal(source.rpc.state.calls.length, reads);
    // A different owner claim is never admitted by the kept binding.
    const other = await verifier.verify({
      ...seller,
      owner: source.asset,
    });
    assert.equal(other.ok, false);
    // Expired: the registry is read again, and the outage now excludes the seller.
    now += BUYER_IDENTITY.freshLookupMs;
    assert.equal((await verifier.verify(seller)).ok, false);
    assert.ok(source.rpc.state.calls.length > reads);
  } finally {
    await source.close();
  }
});

void test('a failed or refused check keeps nothing for reuse', async () => {
  const source = await fixture();
  try {
    let now = 1_000_000;
    const verifier = await openBuyerIdentityVerifier(
      source.environment,
      source.rpc.rpc,
      undefined,
      { now: () => now },
    );
    const seller = source.config.sellers[0]!;
    source.rpc.state.failingMethods.add('getGenesisHash');
    assert.equal((await verifier.verify(seller)).ok, false);
    source.rpc.state.failingMethods.delete('getGenesisHash');
    const reads = source.rpc.state.calls.length;
    now += 1;
    assert.equal((await verifier.verify(seller)).ok, true);
    assert.ok(source.rpc.state.calls.length > reads);
  } finally {
    await source.close();
  }
});

void test('selection identity may set how long a binding is reused, from 0 to an hour', async () => {
  const source = await fixture();
  try {
    const { parseBuyerSelectionConfig } =
      await import('@gyblos/buyer/selection-config');
    const rpcUrl = 'https://rpc.test';
    const parse = (identity: Record<string, unknown>) =>
      parseBuyerSelectionConfig({ ...source.config, identity }).identity;
    assert.deepEqual(parse({ rpcUrl }), { rpcUrl });
    for (const reuseMs of [0, 60_000, BUYER_IDENTITY.maxFreshLookupMs])
      assert.deepEqual(parse({ rpcUrl, reuseMs }), { rpcUrl, reuseMs });
    for (const reuseMs of [-1, 1.5, BUYER_IDENTITY.maxFreshLookupMs + 1, '0'])
      assert.throws(() => parse({ rpcUrl, reuseMs }));
  } finally {
    await source.close();
  }
});
