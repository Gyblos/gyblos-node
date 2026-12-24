import assert from 'node:assert/strict';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import type { BuyerExecutionFactory } from '@gyblos/buyer/free-startup';
import { quoteBuyerExecution } from '@gyblos/buyer/quote-startup';
import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { DIAGNOSTIC_OUTCOMES } from '@gyblos/runtime/constants';

import {
  failedDepositAnswers,
  landedDeposit,
  OFFLINE_RPC_URL,
  RENT_FAILURE,
  REQUEST_ID,
  unsentRig,
  type Records,
} from './support/unsent-opening';

type Context = Parameters<BuyerExecutionFactory>[0];
type Rig = Awaited<ReturnType<typeof unsentRig>>['rig'];

function startContext(
  rig: Rig,
  diagnostics: (record: Records[number]) => void = () => {},
) {
  const terms = rig.terms;
  return {
    prepared: {
      config: {
        request: {
          network: terms.network,
          asset: terms.mint,
          maxAtomic: '1000',
        },
        sellers: [{ nodeId: terms.sellerNodeId, owner: terms.owner }],
        discovery: { open: true },
        session: { depositAtomic: terms.depositAtomic, lifetimeMs: 3_600_000 },
      },
      stats: { rows: new Map(), async save() {} },
    },
    endpoint: {},
    relayOnly: false,
    diagnostics,
    role: {
      role: P2P_ROLES.BUYER,
      buyer: terms.buyer,
      mint: terms.mint,
      rpcUrl: OFFLINE_RPC_URL,
    },
    dependencies: {},
  } as unknown as Context;
}

async function openingState(home: string, sellerNodeId: string) {
  const entries = await inspectBatchPool(
    batchPoolPathsIn({ GYBLOS_HOME: home }),
    {
      includeLegacy: true,
    },
  );
  return entries.find((entry) => entry.terms.sellerNodeId === sellerNodeId);
}

async function until(check: () => Promise<boolean>, budgetMs: number) {
  const stop = performance.now() + budgetMs;
  while (performance.now() < stop) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return false;
}

function withHome(t: { after(fn: () => void): void }, home: string) {
  const previous = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
  });
}

for (const legacy of [false, true])
  void test(
    legacy
      ? 'startup proves absence for a sent legacy opening without a request'
      : 'starting the buyer checks an opening with no request left in the background and releases it when proven absent',
    async (t) => {
      const rig = await unsentRig(t, false);
      const seller = rig.rig.terms.sellerNodeId;
      const deposit = await landedDeposit(rig);
      assert.equal(await rig.held.resolve(seller, REQUEST_ID), true);
      await rig.held.dispose();
      const home = legacy ? join(rig.rig.root, 'legacy') : rig.rig.root;
      if (legacy) {
        const paths = batchPoolPathsIn({ GYBLOS_HOME: home });
        await mkdir(paths.directory, { recursive: true, mode: 0o700 });
        await copyFile(
          batchPoolChannelPaths(rig.pool, seller).state,
          paths.legacy.state,
        );
        const row = await openingState(home, seller);
        assert.equal(row?.legacy, true);
        assert.equal(row.uncertain, true);
        assert.equal(row.requestId, null);
        assert.equal(row.stored?.openingPending, true);
      }
      const answer = failedDepositAnswers(deposit, RENT_FAILURE);
      t.mock.method(
        globalThis,
        'fetch',
        (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
          answer(String(input), init ?? {}),
      );
      withHome(t, home);
      const runtime = await quoteBuyerExecution({})(startContext(rig.rig));
      t.after(() => runtime.close());
      const released = await until(
        async () =>
          (await openingState(home, seller))?.stored?.notCreated === true,
        5_000,
      );
      assert.equal(released, true);
    },
  );

void test('starting the buyer does not probe an opening whose request is still held in the pool', async (t) => {
  const rig = await unsentRig(t, false);
  const seller = rig.rig.terms.sellerNodeId;
  const deposit = await landedDeposit(rig);
  const answer = failedDepositAnswers(deposit, RENT_FAILURE);
  t.mock.method(
    globalThis,
    'fetch',
    (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      answer(String(input), init ?? {}),
  );
  withHome(t, rig.rig.root);
  const runtime = await quoteBuyerExecution({})(startContext(rig.rig));
  t.after(() => runtime.close());
  const released = await until(
    async () =>
      (await openingState(rig.rig.root, seller))?.stored?.notCreated === true,
    1_500,
  );
  assert.equal(released, false);
  assert.equal(
    (await openingState(rig.rig.root, seller))?.requestId,
    REQUEST_ID,
  );
});

void test('a stalled RPC does not delay the buyer start', async (t) => {
  const rig = await unsentRig(t, false);
  const seller = rig.rig.terms.sellerNodeId;
  assert.equal(await rig.held.resolve(seller, REQUEST_ID), true);
  await rig.held.dispose();
  t.mock.method(
    globalThis,
    'fetch',
    (_input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new Error('stalled RPC aborted')),
        );
      }),
  );
  withHome(t, rig.rig.root);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const start = quoteBuyerExecution({})(startContext(rig.rig));
  const runtime = await Promise.race([
    start,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error('the buyer start waited for the RPC')),
        2_000,
      );
    }),
  ]).finally(() => clearTimeout(timer));
  t.after(() => runtime.close());
  assert.ok(runtime.close);
});

void test('closing the buyer stops an opening check that is waiting on the chain', async (t) => {
  const rig = await unsentRig(t, true);
  const seller = rig.rig.terms.sellerNodeId;
  assert.equal(await rig.held.resolve(seller, REQUEST_ID), true);
  await rig.held.dispose();
  let pending: AbortSignal | undefined;
  t.mock.method(
    globalThis,
    'fetch',
    (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      pending =
        init?.signal ?? (input instanceof Request ? input.signal : undefined);
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new Error('stalled RPC aborted')),
        );
      });
    },
  );
  withHome(t, rig.rig.root);
  const runtime = await quoteBuyerExecution({})(startContext(rig.rig));
  assert.equal(await until(async () => pending !== undefined, 5_000), true);
  await runtime.close();
  assert.equal(pending?.aborted, true);
});

void test('a start-time opening check that cannot read the pool is recorded with the diagnostic envelope', async (t) => {
  const rig = await unsentRig(t, false);
  await rig.held.dispose();
  const child = batchPoolChannelPaths(
    batchPoolPathsIn({ GYBLOS_HOME: rig.rig.root }),
    rig.rig.terms.sellerNodeId,
  );
  await writeFile(child.state, '{not json');
  const records: Records = [];
  withHome(t, rig.rig.root);
  const runtime = await quoteBuyerExecution({})(
    startContext(rig.rig, (record) => records.push(record)),
  );
  t.after(() => runtime.close());
  const recorded = await until(
    async () =>
      records.some((record) => record.outcome === DIAGNOSTIC_OUTCOMES.FAILURE),
    5_000,
  );
  assert.equal(recorded, true);
  assert.equal(
    records.filter((record) => record.outcome === DIAGNOSTIC_OUTCOMES.FAILURE)
      .length,
    1,
  );
  assert.equal(JSON.stringify(records).includes(rig.rig.root), false);
});
