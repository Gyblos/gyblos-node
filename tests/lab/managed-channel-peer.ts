import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';

import {
  executeApiKeySession,
  recordApiKeyPayment,
  reserveApiKey,
} from '@gyblos/buyer/api-key-execution';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import type { ChatDelta } from '@gyblos/buyer/free-sse';
import { approvedPayment } from '@gyblos/buyer/paid-stop';
import { openBuyerApiKeys } from '@gyblos/node/buyer-api-key-storage';
import type { BuyerApiKeyOperation } from '@gyblos/node/buyer-api-keys';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';

import { batchDeferred } from '../support/batch-deferred';
import { managedChannelSession } from './managed-channel-session';

function streamingBarrier(count: number) {
  const entered = batchDeferred<void>();
  const paused = batchDeferred<void>();
  const resumed = batchDeferred<void>();
  let generating = count;
  let emitted = count;
  function release() {
    entered.resolve();
    resumed.resolve();
  }
  async function wait(barrier: Promise<void>, signal?: AbortSignal) {
    if (signal?.aborted) release();
    signal?.addEventListener('abort', release, { once: true });
    try {
      await barrier;
    } finally {
      signal?.removeEventListener('abort', release);
    }
  }
  return {
    entering(signal?: AbortSignal) {
      if (--generating === 0) entered.resolve();
      return wait(entered.promise, signal);
    },
    sent(signal: AbortSignal) {
      if (--emitted === 0) paused.resolve();
      return wait(resumed.promise, signal);
    },
    paused: paused.promise,
    release,
  };
}

const maxTokens = 32;
const maxAtomic = '20000';
export async function managedChannelPeer(
  t: TestContext,
  cachedInputAtomicPerMtok?: string,
  width: 1 | 2 = 2,
  engine?: Parameters<typeof managedChannelSession>[5],
) {
  const resources = new AsyncDisposableStack();
  t.after(() => resources.disposeAsync());
  let barrier: ReturnType<typeof streamingBarrier> | undefined;
  const channel = await managedChannelSession(
    t,
    resources,
    async (signal) => barrier?.entering(signal),
    cachedInputAtomicPerMtok,
    width,
    engine,
  );
  const { terms, selection, permissions } = channel;
  const { buyer: payer, network, mint, sellerNodeId, depositAtomic } = terms;
  const scope = { payer, network, mint };
  const openKeys = () => openBuyerApiKeys({ GYBLOS_HOME: channel.root }, scope);
  let keys = await openKeys();
  resources.defer(() => keys.close());
  const key = await keys.create('Loopback fixture', depositAtomic);
  const token = randomUUID();
  let calls = 0;
  let approvals = 0;
  let cacheUsage = cachedInputAtomicPerMtok !== undefined;
  async function execute(
    input: FreeExecutionBuildInput,
    signal: AbortSignal,
    emit?: ChatDelta,
    _route?: unknown,
    permission?: BuyerApiKeyOperation,
  ) {
    assert.ok(permission);
    const quote = await channel.quote(
      ++calls,
      input.maxTokens,
      permission.ceiling(maxAtomic),
      cacheUsage,
    );
    await reserveApiKey(permission, quote, signal);
    const id = quote.offer.requestId;
    permissions.set(id, permission);
    let first = true;
    try {
      const result = await executeApiKeySession(permission, sellerNodeId, () =>
        channel.pool.execute(quote, input, signal, async (text, reasoning) => {
          await emit?.(text, undefined, reasoning);
          if (first && text && !reasoning) {
            first = false;
            await barrier?.sent(signal);
          }
        }),
      );
      const payment = approvedPayment(quote.offer.maxAtomic, result.approval);
      approvals++;
      await recordApiKeyPayment(permission, payment, result.value);
      return { ...result.value, payment, execution: OFFER_PRICING_KINDS.PAID };
    } finally {
      permissions.delete(id);
    }
  }
  const start = (port: number) =>
    startFreeBuyerHttp(
      execute,
      {
        selection,
        maxTokens,
        paidAnswers: true,
        pinnedNodeId: sellerNodeId,
        parallel: width,
      },
      {
        port,
        token,
        apiKeys: keys,
        stream: execute,
        desktopPolicy: {
          ...scope,
          depositAtomic,
          maxAtomic,
          lifetimeMs: channel.lifetimeMs,
        },
      },
    );
  let host = await start(0);
  resources.defer(() => host.close());
  const url = new URL(host.url);
  return {
    url: url.origin,
    key: key.secret,
    model: selection.modelId,
    seller: sellerNodeId,
    portfolio: channel.portfolio,
    prices: channel.prices,
    reconcileReceipts: channel.reconcileReceipts,
    maxAtomic,
    maxTokens,
    snapshot: () => ({ ...channel.snapshot(), calls, approvals }),
    pauseNext(count = 1) {
      assert.ok(count === 1 || count === 2);
      assert.equal(barrier, undefined);
      const current = streamingBarrier(count);
      barrier = current;
      function release() {
        if (barrier === current) barrier = undefined;
        t.signal.removeEventListener('abort', release);
        current.release();
      }
      resources.defer(release);
      t.signal.addEventListener('abort', release, { once: true });
      return { paused: current.paused, release };
    },
    async restart(options?: { cacheUsage: boolean; reopenChannel?: boolean }) {
      await host.close();
      await keys.close();
      if (options?.reopenChannel) await channel.reopen();
      keys = await openKeys();
      cacheUsage =
        cachedInputAtomicPerMtok !== undefined ||
        (options?.cacheUsage ?? false);
      host = await start(Number(url.port));
      assert.equal(new URL(host.url).origin, url.origin);
    },
    async settle() {
      const state = (await keys.snapshot()).keys[0]!;
      assert.equal(state.reservedAtomic, '0');
      return channel.settle(state.approvedAtomic);
    },
  };
}
