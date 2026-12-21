import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { channelChecksAt } from '@gyblos/buyer/channel-checks';
import {
  observationKey,
  observeChannelAt,
  openReads,
} from '@gyblos/buyer/channel-observer';
import * as retiring from '@gyblos/buyer/session-retirement';
import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';

import { multisellerLoopback } from './support/multiseller-session';

const RPC_URL = 'http://127.0.0.1:9';

type RpcFetch = Parameters<typeof channelChecksAt>[1];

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
  const fetcher: NonNullable<RpcFetch> = async (url) => {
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
    (fetcher: NonNullable<RpcFetch>) => observeChannelAt(RPC_URL, fetcher),
    (fetcher: NonNullable<RpcFetch>) =>
      retiring.observe({}, { rpcFetch: fetcher }, RPC_URL),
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
