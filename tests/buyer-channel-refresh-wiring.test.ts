import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { after, test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import {
  observationKey,
  openReads,
  type channelObserver,
} from '@gyblos/buyer/channel-observer';
import { BUYER_CHANNEL_OBSERVATION } from '@gyblos/buyer/constants';
import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import type { RpcFetch } from '@gyblos/node/request-timing';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';
import {
  createRequestTimer,
  runWithRequestTimer,
} from '@gyblos/runtime/request-timing';

import { multisellerLoopback } from './support/multiseller-session';

declare global {
  var capturedChannelReads: {
    args: Parameters<typeof channelObserver>;
    read: 'single' | 'full';
    signal?: AbortSignal;
    timer: unknown;
  }[];
  var hangingChannelReads: boolean;
}
globalThis.capturedChannelReads = [];
globalThis.hangingChannelReads = false;

const RPC_URL = 'http://127.0.0.1:9';
const REFRESH_MS = 100;
const observer = import.meta.resolve('@gyblos/buyer/channel-observer');
const checks = import.meta.resolve('@gyblos/buyer/channel-checks');
const timing = import.meta.resolve('@gyblos/runtime/request-timing');
const capturing = `import { currentRequestTimer } from ${JSON.stringify(timing)};
export * from ${JSON.stringify(observer)};
export function channelObserver(...args) {
  const capture = (read, signal) =>
    globalThis.capturedChannelReads.push({ args, read, signal, timer: currentRequestTimer() });
  return {
    async unchanged(id, signal) {
      capture('single', signal);
      if (globalThis.hangingChannelReads) return new Promise(() => {});
      return BigInt(globalThis.capturedChannelReads.length);
    },
    async status(id, signal) {
      capture('full', signal);
      return ${JSON.stringify(SESSION_STATES.OPEN)};
    },
  };
}
export const channelObserversAt = (rpcUrl, fetcher) => (key, paths, terms) =>
  channelObserver(rpcUrl, paths, terms, fetcher);`;
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === './channel-reconcile-observer' && context.parentURL === checks
      ? {
          url: 'data:text/javascript,' + encodeURIComponent(capturing),
          shortCircuit: true,
        }
      : next(name, context),
});
const { channelChecksAt } = await import('@gyblos/buyer/channel-checks');
const { refreshMs, staleMs } = BUYER_CHANNEL_OBSERVATION;
after(() => hooks.deregister());

async function openChannel(t: TestContext, routed?: RpcFetch) {
  capturedChannelReads.length = 0;
  const fixture = await multisellerLoopback();
  const home = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = join(fixture.a.root, 'multi');
  const checks = channelChecksAt(RPC_URL, routed);
  const pool = createBuyerSessionPool(fixture.options);
  t.after(async () => {
    await pool.close();
    await fixture.close();
    if (home === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = home;
  });
  const offer = fixture.offers[0]!;
  await pool.execute(
    await offer.quote(1),
    offer.input,
    AbortSignal.timeout(30_000),
  );
  const seller = fixture.a.terms.sellerNodeId;
  const pools = batchPoolPathsIn(process.env);
  const row = (await inspectBatchPool(pools)).find(
    (entry) => entry.terms.sellerNodeId === seller,
  );
  const channelId = row?.stored?.snapshot.channelId;
  assert.ok(row?.stored && channelId);
  const paths = batchPoolChannelPaths(pools, seller);
  const key = observationKey(RPC_URL, paths, row.stored.terms, channelId);
  openReads.settle(key, openReads.begin(key), true);
  return { checks, pool, offer, key };
}

async function readsReach(count: number) {
  const deadline = Date.now() + 10_000;
  while (capturedChannelReads.length < count && Date.now() < deadline)
    await delay(REFRESH_MS / 10);
}

void test('the read after an answer uses the RPC fetch the buyer composes, every refresh reads the configured RPC directly, neither counts as a read of the request, and closing the buyer stops them', async (t) => {
  Object.assign(BUYER_CHANNEL_OBSERVATION, { refreshMs: REFRESH_MS });
  t.after(() => Object.assign(BUYER_CHANNEL_OBSERVATION, { refreshMs }));
  const routed: RpcFetch = async () => new Response(null, { status: 503 });
  const { checks, pool, offer } = await openChannel(t, routed);
  const managed = checks.managed(pool);
  const quote = await offer.quote(2);
  await runWithRequestTimer(createRequestTimer(), () =>
    managed.execute(quote, offer.input, AbortSignal.timeout(30_000)),
  );
  await readsReach(4);
  const routedReads = capturedChannelReads.filter(
    ({ args }) => args[3] === routed,
  );
  const refreshes = capturedChannelReads.filter(
    (read) => !routedReads.includes(read),
  );
  assert.equal(routedReads.at(-1)?.read, 'single');
  assert.ok(refreshes.length >= 2);
  assert.ok(routedReads.every(({ timer }) => timer === undefined));
  for (const {
    args: [rpcUrl, , , fetcher],
    timer,
  } of refreshes) {
    assert.equal(timer, undefined);
    assert.equal(rpcUrl, RPC_URL);
    assert.equal(fetcher, undefined);
  }
  await managed.close();
  const stopped = capturedChannelReads.length;
  await delay(REFRESH_MS * 3);
  assert.equal(capturedChannelReads.length, stopped);
});

void test('an answer that outlasts the refresh or the whole window gets one full check in the background, so the next question still waits for none', async (t) => {
  for (const [name, ageMs, reads] of [
    ['shorter than the refresh', refreshMs - 5_000, ['single']],
    ['45 s', 45_000, ['full', 'single']],
    ['58 s', staleMs - 2_000, ['full', 'single']],
    ['65 s', staleMs + 5_000, ['full', 'single']],
  ] as const) {
    await t.test(name, async (each) => {
      const routed: RpcFetch = async () => new Response(null, { status: 503 });
      const { checks, offer, key } = await openChannel(each, routed);
      const managed = checks.managed({
        async execute() {
          const read = openReads.current(key)!;
          read.started = {
            monotonic: read.started.monotonic - ageMs,
            wall: read.started.wall - ageMs,
          };
          read.full = read.started;
        },
        close: async () => {},
      });
      each.after(() => managed.close());
      const quote = await offer.quote(2);
      await runWithRequestTimer(createRequestTimer(), () =>
        managed.execute(quote),
      );
      await readsReach(reads.length);
      await delay(REFRESH_MS);
      assert.deepEqual(
        capturedChannelReads.map(({ read }) => read),
        reads,
      );
      for (const { args, timer } of capturedChannelReads) {
        assert.equal(args[3], routed);
        assert.equal(timer, undefined);
      }
      assert.equal(openReads.fresh(key), true);
    });
  }
});

void test('a window closed while an answer ran is not opened again after it', async (t) => {
  const { checks, offer, key } = await openChannel(t);
  const managed = checks.managed({
    execute: async () => openReads.invalidate(key),
    close: async () => {},
  });
  await managed.execute(await offer.quote(2));
  await delay(REFRESH_MS * 3);
  assert.equal(capturedChannelReads.length, 0);
  assert.equal(openReads.fresh(key), false);
  await managed.close();
});

void test('closing the buyer cancels the read after an answer', async (t) => {
  globalThis.hangingChannelReads = true;
  t.after(() => {
    globalThis.hangingChannelReads = false;
  });
  const { checks, offer } = await openChannel(t);
  const managed = checks.managed({
    execute: async () => undefined,
    close: async () => {},
  });
  await managed.execute(await offer.quote(2));
  await readsReach(1);
  const [read] = capturedChannelReads;
  assert.equal(read?.signal?.aborted, false);
  await managed.close();
  assert.equal(read?.signal?.aborted, true);
});

void test('a failed request whose channel cannot be looked up closes every reuse window', async (t) => {
  const { checks, offer, key } = await openChannel(t);
  openReads.settle('another channel', openReads.begin('another channel'), true);
  const journal = batchPoolPathsIn(process.env).state;
  const stored = await readFile(journal, 'utf8');
  const managed = checks.managed({
    async execute() {
      await writeFile(journal, '{');
      throw new Error('refused');
    },
    close: async () => {},
  });
  await assert.rejects(managed.execute(await offer.quote(2)), /refused/);
  await writeFile(journal, stored, { mode: 0o600 });
  assert.equal(openReads.fresh(key), false);
  assert.equal(openReads.fresh('another channel'), false);
});
