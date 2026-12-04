import assert from 'node:assert/strict';
import { realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import type { Endpoint } from '@number0/iroh';
import { address, getAddressDecoder } from '@solana/kit';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { BUYER_SELECTION } from '@gyblos/buyer/constants';
import { selectWinner } from '@gyblos/buyer/free-selection';
import { prepareBuyerSelection } from '@gyblos/buyer/selection-runtime';
import { homeLayout } from '@gyblos/config/home';
import { CONTROL_METHODS } from '@gyblos/protocol/constants';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';
import type { ControlService } from '@gyblos/transport-iroh/control-server';

import { sessionRig } from './support/batch-session';
import { discoveryHome, discoveryResponse } from './support/buyer-discovery';
import { selectionFixture } from './support/buyer-selection';
import { socketStream } from './support/control-loopback';
import { addClaimant, type SyntheticChain } from './support/identity-accounts';
import { fixedSigner } from './support/identity-fixture';
import { startFakeRpc } from './support/identity-rpc-fake';

interface QuerySample {
  method: string;
  ms: number;
}

async function paidRig(t: test.TestContext) {
  const home = await discoveryHome();
  t.after(home.close);
  const queries: QuerySample[] = [];
  const run = await selectionFixture(
    false,
    (context) => context,
    (service: ControlService): ControlService => ({
      ...service,
      respond: async (value, peer, signal) => {
        const started = performance.now();
        try {
          return await service.respond(value, peer, signal);
        } finally {
          const method = (value as { method?: unknown }).method;
          queries.push({
            method: typeof method === 'string' ? method : 'unknown',
            ms: performance.now() - started,
          });
        }
      },
    }),
  );
  t.after(run.wire.close);
  const signedCatalog = await run.client.getCatalog();
  const signedPresence = await run.client.getPresence();
  const entry = { catalog: signedCatalog, presence: signedPresence };
  const environment = { GYBLOS_HOME: await realpath(home.directory) };
  const chain: SyntheticChain = new Map();
  const node = {
    address: getAddressDecoder().decode(Buffer.from(run.catalog.nodeId, 'hex')),
    signDetached: (bytes: Uint8Array) => run.nodeSigner(Uint8Array.from(bytes)),
  };
  const asset = (await fixedSigner(42)).address;
  await addClaimant(chain, {
    owner: address(run.catalog.owner),
    asset,
    node,
    sequence: 9007199254740993n,
  });
  const rpc = await startFakeRpc(chain);
  t.after(rpc.close);
  const config = {
    ...run.config,
    identity: { rpcUrl: rpc.url },
    discovery: { baseUrl: 'https://index.test/api/v1/discovery', maxPages: 3 },
  };
  await writeFile(
    join(homeLayout(environment).roles.buyer, BUYER_SELECTION.configFile),
    JSON.stringify(config),
    { mode: 0o600 },
  );
  const prepared = await prepareBuyerSelection(environment);
  if (!prepared?.identity || !prepared.discovery)
    assert.fail('no identity/discovery');
  const identity = prepared.identity;
  const identityStats = { verify: 0, verifyBatch: 0, ms: 0 };
  const timedIdentity = {
    verify: async (
      subject: Parameters<typeof identity.verify>[0],
      signal?: AbortSignal,
    ) => {
      const started = performance.now();
      try {
        return await identity.verify(subject, signal);
      } finally {
        identityStats.verify++;
        identityStats.ms += performance.now() - started;
      }
    },
    verifyBatch: async (
      subjects: Parameters<NonNullable<typeof identity.verifyBatch>>[0],
      signal?: AbortSignal,
    ) => {
      const started = performance.now();
      try {
        return await identity.verifyBatch!(subjects, signal);
      } finally {
        identityStats.verifyBatch++;
        identityStats.ms += performance.now() - started;
      }
    },
  };
  const discovery = prepared.discovery;
  const discoveryStats = { observe: 0, observeMany: 0, permits: 0, ms: 0 };
  const timed = async <Args extends unknown[], Result>(
    key: 'observe' | 'observeMany' | 'permits',
    run: (...args: Args) => Promise<Result>,
    ...args: Args
  ): Promise<Result> => {
    const started = performance.now();
    try {
      return await run(...args);
    } finally {
      discoveryStats[key]++;
      discoveryStats.ms += performance.now() - started;
    }
  };
  const timedDiscovery = {
    ...discovery,
    observe: (...args: Parameters<typeof discovery.observe>) =>
      timed('observe', discovery.observe.bind(discovery), ...args),
    observeMany: (...args: Parameters<typeof discovery.observeMany>) =>
      timed('observeMany', discovery.observeMany.bind(discovery), ...args),
    permits: (...args: Parameters<typeof discovery.permits>) =>
      timed('permits', discovery.permits.bind(discovery), ...args),
  };
  const preparedTimed = {
    ...prepared,
    identity: timedIdentity,
    discovery: timedDiscovery,
  };
  run.context.endpoint = { relayUrl: null, directAddresses: [] };
  run.context.relayOnly = false;
  let dials = 0;
  const endpoint = {
    id: () => ({ toString: () => run.request.params.buyerNodeId }),
    connect: async () => {
      dials++;
      return {
        remoteId: () => ({ toString: () => run.catalog.nodeId }),
        closeReason: () => null,
        close: () => {},
        openBi: async () => socketStream(await run.wire.socket()),
      };
    },
  } as unknown as Endpoint;
  const fetchStats = { calls: 0, ms: 0 };
  t.mock.method(globalThis, 'fetch', async () => {
    const started = performance.now();
    fetchStats.calls++;
    try {
      return discoveryResponse([entry]);
    } finally {
      fetchStats.ms += performance.now() - started;
    }
  });
  const buyer = run.request.params.buyer;
  const options = {
    endpoint,
    buyer,
    relayOnly: false,
    now: run.context.now,
  };
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  const select = () =>
    selectWinner(
      preparedTimed,
      options,
      new Set(),
      AbortSignal.timeout(10_000),
      preparedTimed.config.request,
    );
  const channel = async () => {
    const started = performance.now();
    let observes = 0;
    const result = await paidChannelEligibility(
      { GYBLOS_HOME: rig.root },
      {
        payer: rig.terms.buyer,
        network: rig.terms.network,
        mint: rig.terms.mint,
        nodeId: rig.terms.sellerNodeId,
        owner: rig.terms.owner,
      },
      rig.now,
      async () => {
        observes++;
        return SESSION_STATES.OPEN;
      },
      new AbortController().signal,
    );
    return {
      ms: performance.now() - started,
      observes,
      blocker: result.blocker,
    };
  };
  const round = (value: number) => Math.round(value * 100) / 100;
  const measure = async (request: number) => {
    const base = {
      queries: queries.length,
      dials,
      fetches: fetchStats.calls,
      rpc: rpc.state.calls.length,
      verify: identityStats.verify,
      verifyBatch: identityStats.verifyBatch,
      observe: discoveryStats.observe,
      observeMany: discoveryStats.observeMany,
      permits: discoveryStats.permits,
    };
    const started = performance.now();
    const winner = await select();
    const selectionMs = performance.now() - started;
    const eligibility = await channel();
    const sample = queries.slice(base.queries);
    const of = (method: string) =>
      sample.filter((item) => item.method === method);
    const msOf = (method: string) =>
      round(of(method).reduce((total, item) => total + item.ms, 0));
    const report = {
      request,
      winner: winner.nodeId,
      selectionMs: round(selectionMs),
      discoveryRefresh: {
        fetches: fetchStats.calls - base.fetches,
        observeMany: discoveryStats.observeMany - base.observeMany,
        ms: round(fetchStats.ms),
      },
      identityResolution: {
        verify: identityStats.verify - base.verify,
        verifyBatch: identityStats.verifyBatch - base.verifyBatch,
        getProgramAccounts: rpc.state.calls
          .slice(base.rpc)
          .filter((call) => call === 'getProgramAccounts').length,
        ms: round(identityStats.ms),
      },
      sellerSnapshots: {
        dials: dials - base.dials,
        catalog: of(CONTROL_METHODS.CATALOG).length,
        presence: of(CONTROL_METHODS.PRESENCE).length,
        ms: round(
          msOf(CONTROL_METHODS.CATALOG) + msOf(CONTROL_METHODS.PRESENCE),
        ),
      },
      quoteRace: {
        offers: of(CONTROL_METHODS.OFFER).length,
        ms: msOf(CONTROL_METHODS.OFFER),
      },
      channelEligibility: eligibility,
    };
    console.log(`PREADSPATCH ${JSON.stringify(report)}`);
    return report;
  };
  return { measure, nodeId: run.catalog.nodeId };
}

void test('warm paid predispatch per-phase measurement with an open channel', async (t) => {
  const rig = await paidRig(t);
  const first = await rig.measure(1);
  const second = await rig.measure(2);
  assert.equal(first.winner, rig.nodeId);
  assert.equal(second.winner, rig.nodeId);
  assert.equal(first.channelEligibility.blocker, null);
  assert.equal(second.channelEligibility.blocker, null);
});

void test('a warm paid request reuses its still-valid verified snapshot and only asks for a fresh quote', async (t) => {
  const rig = await paidRig(t);
  const first = await rig.measure(1);
  const second = await rig.measure(2);
  assert.equal(first.sellerSnapshots.catalog, 1);
  assert.equal(first.sellerSnapshots.presence, 1);
  assert.equal(first.quoteRace.offers, 1);
  assert.equal(second.sellerSnapshots.catalog, 0);
  assert.equal(second.sellerSnapshots.presence, 0);
  assert.equal(second.quoteRace.offers, 1);
  assert.ok(
    second.identityResolution.verify + second.identityResolution.verifyBatch >
      0,
  );
  assert.ok(
    second.discoveryRefresh.observeMany +
      second.discoveryRefresh.fetches +
      second.channelEligibility.observes >
      0,
  );
});
