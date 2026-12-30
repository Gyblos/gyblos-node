import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import { serveSellerTransport } from '@gyblos/node/seller-transport';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';
import { createBatchChannelClient } from '@gyblos/transport-iroh/batch-client';

import { endpoint, within } from '../support/native-fixture';
import { NATIVE_CAPABILITY } from '../support/native-runtime';
import { sellerPlaces } from '../support/seller-places';

void test(
  'a buyer that drops its connection while opening leaves its place to the next buyer',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const alpns = [BATCH_CHANNEL.alpn, SESSION_BLOCKS.alpn];
    const server = await endpoint(undefined, alpns);
    const leaving = await endpoint(undefined, alpns);
    const next = await endpoint(undefined, alpns);
    t.after(async () => {
      await leaving.close();
      await next.close();
    });
    const places = await sellerPlaces(t, {
      sellerNodeId: server.id().toString(),
      buyerNodeIds: [leaving, next].map((peer) => peer.id().toString()),
      buyerCount: 2,
    });
    const cuts: boolean[] = [];
    const { service } = places.seller().host;
    const transport = serveSellerTransport(
      server,
      {
        free: undefined,
        batchSessions: {
          ...service,
          exchange: (request, peer, signal, ...tail) => {
            signal.addEventListener('abort', () => cuts.push(true), {
              once: true,
            });
            return service.exchange(request, peer, signal, ...tail);
          },
        },
      },
      {
        relayOnly: false,
        limits: { transport: TRANSPORT_LIMITS, maxFreeBuyers: 1 },
      },
    );
    t.after(() => transport.close());
    const seller = server.id().toString();
    const client = createBatchChannelClient(leaving, server.addr(), seller);
    const other = createBatchChannelClient(next, server.addr(), seller);
    t.after(() => other.close());
    const before = places.rig.vm.sends();
    places.whileChecking(async () => {
      await client.close();
      while (!cuts.length) await pause(5);
    });
    await assert.rejects(within(client.exchange(await places.request(0))));
    await within(
      (async () => {
        while (!(await places.free())) await pause(20);
      })(),
    );
    assert.deepEqual(cuts, [true], 'the seller saw the connection drop');
    assert.equal(places.rig.vm.sends(), before, 'nothing was sent');
    await within(other.exchange(await places.request(1)));
    assert.equal(places.rig.vm.sends(), before + 1, 'the next buyer deposited');
  },
);
