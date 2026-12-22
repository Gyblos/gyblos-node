import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { after, test } from 'node:test';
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
import {
  createRequestTimer,
  runWithRequestTimer,
} from '@gyblos/runtime/request-timing';

import { multisellerLoopback } from './support/multiseller-session';

declare global {
  var capturedChannelReads: {
    args: Parameters<typeof channelObserver>;
    timer: unknown;
  }[];
}
globalThis.capturedChannelReads = [];

const RPC_URL = 'http://127.0.0.1:9';
const REFRESH_MS = 100;
const observer = import.meta.resolve('@gyblos/buyer/channel-observer');
const checks = import.meta.resolve('@gyblos/buyer/channel-checks');
const timing = import.meta.resolve('@gyblos/runtime/request-timing');
const capturing = `import { currentRequestTimer } from ${JSON.stringify(timing)};
export * from ${JSON.stringify(observer)};
export function channelObserver(...args) {
  return {
    async unchanged() {
      globalThis.capturedChannelReads.push({ args, timer: currentRequestTimer() });
      return BigInt(globalThis.capturedChannelReads.length);
    },
  };
}`;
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
const { refreshMs } = BUYER_CHANNEL_OBSERVATION;
Object.assign(BUYER_CHANNEL_OBSERVATION, { refreshMs: REFRESH_MS });
after(() => {
  hooks.deregister();
  Object.assign(BUYER_CHANNEL_OBSERVATION, { refreshMs });
});

void test('the read after an answer uses the RPC fetch the buyer composes, every refresh reads the configured RPC directly, neither counts as a read of the request, and closing the buyer stops them', async (t) => {
  const fixture = await multisellerLoopback();
  const home = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = join(fixture.a.root, 'multi');
  const routed: RpcFetch = async () => new Response(null, { status: 503 });
  const checksAt = channelChecksAt(RPC_URL, routed);
  const pool = createBuyerSessionPool(fixture.options);
  const managed = checksAt.managed(pool);
  t.after(async () => {
    await managed.close();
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
  const quote = await offer.quote(2);
  await runWithRequestTimer(createRequestTimer(), () =>
    managed.execute(quote, offer.input, AbortSignal.timeout(30_000)),
  );
  const deadline = Date.now() + 10_000;
  while (capturedChannelReads.length < 3 && Date.now() < deadline)
    await delay(REFRESH_MS / 10);
  const [answered, ...refreshes] = capturedChannelReads;
  assert.ok(refreshes.length >= 2);
  assert.equal(answered?.args[3], routed);
  assert.equal(answered?.timer, undefined);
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
