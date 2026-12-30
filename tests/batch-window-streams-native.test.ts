import assert from 'node:assert/strict';
import { test } from 'node:test';

import { sellerLimits } from '@gyblos/node/node-config-limits';
import { BATCH_CHANNEL, BATCH_METHODS } from '@gyblos/protocol/batch-channel';
import { encodeControlFrame } from '@gyblos/protocol/control-framing';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';
import { UNMETERED } from '@gyblos/transport-iroh/batch-quota';
import { handleBatchChannelConnection } from '@gyblos/transport-iroh/batch-server';
import { HTTP_OVER_IROH } from '@gyblos/transport-iroh/constants';
import { createPeerLimiter } from '@gyblos/transport-iroh/limiter';

import { batchDeferred } from './support/batch-deferred';
import { endpoint, within } from './support/native-fixture';
import { NATIVE_TEST_OPTIONS } from './support/native-runtime';

const channelId = '1'.repeat(32);
const bytes = [
  ...encodeControlFrame(
    {
      version: BATCH_CHANNEL.version,
      requestId: '12'.repeat(16),
      method: BATCH_METHODS.SNAPSHOT,
      params: { channelId },
    },
    BATCH_CHANNEL.requestBytes,
  ),
];
const snapshot = {
  channelId,
  state: SESSION_STATES.OPEN,
  expiresAt: 1800000000000,
  cumulativeAtomic: '0',
  reservedAtomic: '0',
};

void test(
  'C03 closed launch streams cannot strand the last requests of a full native window',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const width = 500;
    const alpn = SESSION_BLOCKS.windowAlpn;
    const seller = await endpoint(undefined, [alpn]);
    t.after(() => seller.close());
    const buyer = await endpoint(undefined, [alpn]);
    t.after(() => buyer.close());
    async function accept() {
      const next = await seller.acceptNext();
      assert.ok(next);
      return (await next.accept()).connect();
    }
    const [host, client] = await within(
      Promise.all([
        accept(),
        buyer.connect(seller.addr(), [...Buffer.from(alpn)]),
      ]),
    );
    const limiter = createPeerLimiter(
      Date.now,
      sellerLimits({ maxConcurrentRequests: width }).transport,
    );
    const peer = buyer.id().toString();
    const full = batchDeferred<void>();
    const finish = batchDeferred<void>();
    let held = 0;
    let measuring = false;
    const serving = handleBatchChannelConnection(
      host,
      {
        async exchange() {
          if (measuring) {
            if (++held === width) full.resolve();
            await finish.promise;
          }
          return { snapshot };
        },
      },
      t.signal,
      (signal) => limiter.waitQuery(peer, signal, width),
      () => false,
      () => true,
      UNMETERED,
      true,
      undefined,
      width,
    );
    async function call() {
      const stream = await client.openBi();
      await stream.send.writeAll(bytes);
      await stream.send.finish();
      assert.ok(
        (await stream.recv.readToEnd(BATCH_CHANNEL.responseBytes)).length,
      );
    }
    const burst = () => Promise.all(Array.from({ length: width }, call));
    try {
      for (let i = 0; i < 3; i++) await within(call());
      await within(burst(), 10000);
      await within(burst(), 10000);
      measuring = true;
      const pending = burst();
      try {
        await within(Promise.race([full.promise, pending]), 5000);
        assert.equal(held, width);
        assert.equal(limiter.enterQuery(peer, width), undefined);
      } finally {
        t.diagnostic(
          'Simultaneous seller streams before first response: ' + String(held),
        );
        finish.resolve();
        await within(pending, 10000);
      }
    } finally {
      client.close(HTTP_OVER_IROH.streamCloseCode, []);
      await within(serving);
    }
  },
);
