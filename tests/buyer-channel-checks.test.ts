import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { channelChecksAt } from '@gyblos/buyer/channel-checks';
import {
  observationKey,
  observeChannelAt,
  openReads,
} from '@gyblos/buyer/channel-observer';
import { refreshIn } from '@gyblos/buyer/channel-refresh';
import { BUYER_CHANNEL_OBSERVATION } from '@gyblos/buyer/constants';
import * as retiring from '@gyblos/buyer/session-retirement';
import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import type { RpcFetch } from '@gyblos/node/request-timing';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import {
  OPENING_STATUS,
  type OpeningStatus,
} from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';

const RPC_URL = 'http://127.0.0.1:9';
const PROOF_MS = 300;

async function warmWindow(t: TestContext, fetcher?: RpcFetch) {
  const fixture = await multisellerLoopback();
  const home = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = join(fixture.a.root, 'multi');
  const checks = channelChecksAt(RPC_URL, fetcher);
  const pool = createBuyerSessionPool({
    ...fixture.options,
    channelCurrent: checks.channelCurrent,
  });
  t.after(async () => {
    await pool.close();
    await fixture.close();
    if (home === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = home;
  });
  const execute = checks.answered(pool.execute.bind(pool));
  const offer = fixture.offers[0]!;
  const ask = async (index: number) =>
    execute(await offer.quote(index), offer.input, AbortSignal.timeout(30_000));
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
  const current = async (index: number) =>
    checks.channelCurrent(await offer.quote(index), AbortSignal.timeout(5_000));
  assert.equal(await current(2), true);
  return {
    fixture,
    ask,
    current,
    key,
    paths,
    terms: row.stored.terms,
    channelId,
  };
}

void test('a request the seller refuses on a closed channel closes the reuse window, so the next request reads the channel first', async (t) => {
  const warm = await warmWindow(t);
  await warm.fixture.rigs[0]!.seller().close();
  await assert.rejects(warm.ask(2));
  assert.equal(await warm.current(3), false);
});

void test('the check after an answer that cannot read the channel closes the reuse window', async (t) => {
  const warm = await warmWindow(t);
  await warm.ask(2);
  const deadline = Date.now() + 10_000;
  while (openReads.fresh(warm.key) && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(await warm.current(3), false);
});

function recorder() {
  const urls: string[] = [];
  const fetcher: RpcFetch = async (url) => {
    urls.push(url);
    return new Response(null, { status: 503 });
  };
  return { urls, fetcher };
}

void test('the check after an answer and the channel observer read the chain through the RPC fetch the buyer composes', async (t) => {
  const checked = recorder();
  const warm = await warmWindow(t, checked.fetcher);
  await warm.ask(2);
  const deadline = Date.now() + 10_000;
  while (openReads.fresh(warm.key) && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(checked.urls.length > 0);
  assert.ok(checked.urls.every((url) => url === RPC_URL));
  for (const observe of [
    (fetcher: RpcFetch) => observeChannelAt(RPC_URL, fetcher),
    (fetcher: RpcFetch) => retiring.observe({}, { rpcFetch: fetcher }, RPC_URL),
  ]) {
    const observed = recorder();
    openReads.invalidate(warm.key);
    await observe(observed.fetcher)(
      warm.paths,
      warm.terms,
      warm.channelId,
      AbortSignal.timeout(5_000),
    ).catch(() => undefined);
    assert.ok(observed.urls.length > 0);
    assert.ok(observed.urls.every((url) => url === RPC_URL));
  }
});

async function openingWith(
  t: TestContext,
  status: () => Promise<OpeningStatus>,
) {
  const fixture = await multisellerLoopback();
  const home = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = join(fixture.a.root, 'multi');
  Object.assign(fixture.a.buyerOptions, { openingStatus: status });
  const checks = channelChecksAt(RPC_URL);
  const pool = createBuyerSessionPool({
    ...fixture.options,
    pool: () => checks.proving(fixture.options.pool()),
  });
  t.after(async () => {
    await pool.close();
    await fixture.close();
    if (home === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = home;
  });
  const offer = fixture.offers[0]!;
  const seller = fixture.a.terms.sellerNodeId;
  return {
    ask: async () =>
      pool.execute(
        await offer.quote(1),
        offer.input,
        AbortSignal.timeout(30_000),
      ),
    current: async () =>
      checks.channelCurrent(await offer.quote(2), AbortSignal.timeout(5_000)),
    async refreshIn() {
      const pools = batchPoolPathsIn(process.env);
      const row = (await inspectBatchPool(pools)).find(
        (entry) => entry.terms.sellerNodeId === seller,
      );
      const channelId = row?.stored?.snapshot.channelId;
      assert.ok(row?.stored && channelId);
      return refreshIn(
        openReads,
        observationKey(
          RPC_URL,
          batchPoolChannelPaths(pools, seller),
          row.stored.terms,
          channelId,
        ),
      );
    },
  };
}

void test('a proven opening opens the reuse window from the time its own check started', async (t) => {
  const started: number[] = [];
  const opening = await openingWith(t, async () => {
    started.push(performance.now());
    await new Promise((resolve) => setTimeout(resolve, PROOF_MS));
    return started.length === 1
      ? OPENING_STATUS.UNKNOWN
      : OPENING_STATUS.PRESENT;
  });
  await opening.ask();
  assert.equal(await opening.current(), true);
  assert.equal(started.length, 2);
  const left = await opening.refreshIn();
  const windowStart =
    performance.now() - (BUYER_CHANNEL_OBSERVATION.refreshMs - left!);
  const [first, proof] = started;
  assert.ok(windowStart >= first! + PROOF_MS, `${windowStart}, ${started}`);
  assert.ok(windowStart < proof! + PROOF_MS / 2, `${windowStart}, ${started}`);
});

void test('an opening that is not proven opens no reuse window', async (t) => {
  const opening = await openingWith(t, async () => OPENING_STATUS.ABSENT);
  await assert.rejects(opening.ask());
  assert.equal(await opening.current(), false);
});

void test('a proven opening opens the reuse window only while the buyer has signed no charge that could be settled', async (t) => {
  for (const [cumulativeAtomic, opens] of [
    ['0', true],
    ['1', false],
  ] as const) {
    await t.test(cumulativeAtomic, async (each) => {
      const fixture = await multisellerLoopback();
      const home = process.env.GYBLOS_HOME;
      process.env.GYBLOS_HOME = join(fixture.a.root, 'multi');
      Object.assign(fixture.a.buyerOptions, {
        openingStatus: async () => OPENING_STATUS.PRESENT,
      });
      const checks = channelChecksAt(RPC_URL);
      const real = await fixture.options.pool();
      const pool = await checks.proving(
        Promise.resolve({
          ...real,
          async backend(nodeId) {
            const backend = await real.backend(nodeId);
            return {
              ...backend,
              async create(terms) {
                const buyer = await backend.create(terms);
                return {
                  ...buyer,
                  snapshot: () => ({ ...buyer.snapshot(), cumulativeAtomic }),
                };
              },
            };
          },
        }),
      );
      each.after(async () => {
        await real.dispose();
        await fixture.close();
        if (home === undefined) delete process.env.GYBLOS_HOME;
        else process.env.GYBLOS_HOME = home;
      });
      const { terms } = fixture.a;
      await pool.allocate(terms);
      await pool.begin(terms.sellerNodeId, 'ab'.repeat(16));
      const buyer = await (
        await pool.backend(terms.sellerNodeId)
      ).create(terms);
      each.after(() => buyer.dispose());
      await buyer.open();
      const signal = AbortSignal.timeout(5_000);
      assert.equal(
        await buyer.openingRecovery?.status(signal),
        OPENING_STATUS.PRESENT,
      );
      assert.equal(
        await checks.channelCurrent(await fixture.offers[0]!.quote(1), signal),
        opens,
      );
    });
  }
});
