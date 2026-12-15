import assert from 'node:assert/strict';
import { realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import type { Endpoint } from '@number0/iroh';
import { address, getAddressDecoder } from '@solana/kit';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { selectWinner } from '@gyblos/buyer/free-selection';
import { paidRequote } from '@gyblos/buyer/paid-attempt';
import { prepareBuyerSelection } from '@gyblos/buyer/selection-runtime';
import { sessionSelection } from '@gyblos/buyer/session-startup-ports';
import { homeLayout, ROLE_FILES } from '@gyblos/config/home';
import { ExpiredFundedQuoteError } from '@gyblos/node/batch-buyer';
import { parseBuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { CONTROL_METHODS, FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';
import type { ControlService } from '@gyblos/transport-iroh/control-server';

import { sessionRig } from './support/batch-session';
import { writeBuyerConfig } from './support/buyer-config';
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
  t.mock.method(Date, 'now', () => run.context.now());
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
  await writeBuyerConfig(
    join(homeLayout(environment).roles.buyer, ROLE_FILES.buyerConfig),
    config,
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
  const discoveryStats = { observe: 0, observeMany: 0, permits: 0 };
  const timed = async <Args extends unknown[], Result>(
    key: 'observe' | 'observeMany' | 'permits',
    run: (...args: Args) => Promise<Result>,
    ...args: Args
  ): Promise<Result> => {
    try {
      return await run(...args);
    } finally {
      discoveryStats[key]++;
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
  await rig.serve(1, '40');
  const select = () =>
    selectWinner(
      preparedTimed,
      options,
      new Set(),
      AbortSignal.timeout(10_000),
      preparedTimed.config.request,
    );
  const input = {
    messages: [
      { role: FREE_CHAT_ROLES.USER, content: 'Synthetic paid request' },
    ],
    maxTokens: 16,
  };
  const chosenSelect = (choice: ReturnType<typeof parseBuyerSellerChoice>) => {
    const context = {
      prepared: preparedTimed,
      endpoint,
      relayOnly: false,
    } as unknown as Parameters<typeof sessionSelection>[0];
    const selectChosen = sessionSelection(
      context,
      {},
      buyer,
      () => preparedTimed.config.request,
      input,
      undefined,
      async () => undefined,
      choice,
    );
    return () =>
      selectChosen(new Set(), AbortSignal.timeout(10_000), {
        priceCeilings: preparedTimed.config.request.priceCeilings,
      });
  };
  const chosenRoute = (
    choice: ReturnType<typeof parseBuyerSellerChoice>,
    priceCeilings: { inputAtomicPerMtok: string; outputAtomicPerMtok: string },
  ) => {
    const context = {
      prepared: preparedTimed,
      endpoint,
      relayOnly: false,
    } as unknown as Parameters<typeof sessionSelection>[0];
    const request = { ...preparedTimed.config.request, priceCeilings };
    return sessionSelection(
      context,
      {},
      buyer,
      () => request,
      input,
      undefined,
      async () => undefined,
      choice,
    );
  };
  const channel = async () => {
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
    return { observes, blocker: result.blocker };
  };
  const of = (sample: QuerySample[], method: string) =>
    sample.filter((item) => item.method === method);
  const measure = async () => {
    const base = {
      queries: queries.length,
      dials,
      fetches: fetchStats.calls,
      fetchMs: fetchStats.ms,
      rpc: rpc.state.calls.length,
      verify: identityStats.verify,
      verifyBatch: identityStats.verifyBatch,
      identityMs: identityStats.ms,
      observe: discoveryStats.observe,
      observeMany: discoveryStats.observeMany,
      permits: discoveryStats.permits,
    };
    const winner = await select();
    const eligibility = await channel();
    const sample = queries.slice(base.queries);
    return {
      winner: winner.nodeId,
      discoveryRefresh: {
        fetches: fetchStats.calls - base.fetches,
        fetchMs: Math.round((fetchStats.ms - base.fetchMs) * 100) / 100,
        observeMany: discoveryStats.observeMany - base.observeMany,
      },
      identityResolution: {
        verify: identityStats.verify - base.verify,
        verifyBatch: identityStats.verifyBatch - base.verifyBatch,
        getProgramAccounts: rpc.state.calls
          .slice(base.rpc)
          .filter((call) => call === 'getProgramAccounts').length,
        ms: Math.round((identityStats.ms - base.identityMs) * 100) / 100,
      },
      sellerSnapshots: {
        dials: dials - base.dials,
        catalog: of(sample, CONTROL_METHODS.CATALOG).length,
        presence: of(sample, CONTROL_METHODS.PRESENCE).length,
      },
      quoteRace: { offers: of(sample, CONTROL_METHODS.OFFER).length },
      channelEligibility: eligibility,
    };
  };
  return {
    measure,
    chosenSelect,
    chosenRoute,
    select,
    nodeId: run.catalog.nodeId,
    now: run.context.now,
    queriesSince: (from: number) => queries.slice(from),
    queriesLength: () => queries.length,
    catalog: run.catalog,
  };
}

type RigWinner = Awaited<
  ReturnType<Awaited<ReturnType<typeof paidRig>>['select']>
>;

function choiceOf(winner: RigWinner, now: number) {
  const offer = winner.quote.offer;
  return parseBuyerSellerChoice(
    {
      owner: offer.owner,
      nodeId: offer.nodeId,
      modelId: offer.selection.modelId,
      variant: offer.selection.variant,
      quantization: offer.selection.quantization,
      contextTokens: offer.model.contextTokens,
      inputAtomicPerMtok: offer.prices.inputAtomicPerMtok,
      outputAtomicPerMtok: offer.prices.outputAtomicPerMtok,
      expiresAt: now + 60_000,
    },
    now,
  );
}

void test('a warm paid request reuses its still-valid verified snapshot and only asks for a fresh quote', async (t) => {
  const rig = await paidRig(t);
  const first = await rig.measure();
  const second = await rig.measure();
  assert.equal(first.winner, rig.nodeId);
  assert.equal(second.winner, rig.nodeId);
  assert.equal(first.channelEligibility.blocker, null);
  assert.equal(second.channelEligibility.blocker, null);
  assert.equal(first.sellerSnapshots.catalog, 1);
  assert.equal(first.sellerSnapshots.presence, 1);
  assert.equal(first.quoteRace.offers, 1);
  assert.equal(second.sellerSnapshots.catalog, 0);
  assert.equal(second.sellerSnapshots.presence, 0);
  assert.equal(second.quoteRace.offers, 1);
  assert.equal(second.sellerSnapshots.dials, 1);
  assert.ok(
    second.identityResolution.verify + second.identityResolution.verifyBatch >
      0,
  );
  assert.ok(
    second.discoveryRefresh.fetches +
      second.discoveryRefresh.observeMany +
      second.channelEligibility.observes >
      0,
  );
});

void test('a second chosen-seller paid request does not re-fetch catalog and presence', async (t) => {
  const rig = await paidRig(t);
  const winner = await rig.select();
  const select = rig.chosenSelect(choiceOf(winner, rig.now()));
  await select();
  const mid = rig.queriesLength();
  await select();
  const sample = rig.queriesSince(mid);
  assert.equal(
    sample.filter((item) => item.method === CONTROL_METHODS.CATALOG).length,
    0,
  );
  assert.equal(
    sample.filter((item) => item.method === CONTROL_METHODS.PRESENCE).length,
    0,
  );
  assert.equal(
    sample.filter((item) => item.method === CONTROL_METHODS.OFFER).length,
    1,
  );
});

void test('a chosen seller re-quote stays under the buyer price ceilings that bound the first quote', async (t) => {
  const rig = await paidRig(t);
  const winner = await rig.select();
  const lowered = { inputAtomicPerMtok: '1', outputAtomicPerMtok: '1' };
  const select = rig.chosenRoute(choiceOf(winner, rig.now()), lowered);
  const signal = AbortSignal.timeout(10_000);
  await assert.rejects(select(new Set(), signal, { priceCeilings: lowered }));
  await assert.rejects(
    paidRequote(select, signal, true, async () => false)(winner),
    ExpiredFundedQuoteError,
  );
});
