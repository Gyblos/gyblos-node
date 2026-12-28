import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import {
  setTimeout as sleep,
  setImmediate as turn,
} from 'node:timers/promises';

import type { Connection, Endpoint } from '@number0/iroh';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { IROH_DEADLINES } from '@gyblos/transport-iroh/constants';
import { serveIroh } from '@gyblos/transport-iroh/iroh-server';

import { batchDeferred } from './support/batch-deferred';

const PLACES = 2;

function visitor(id: string, asks: boolean) {
  const ended = batchDeferred<string>();
  const quiet = batchDeferred<void>();
  const cut = quiet.promise.then(() => assert.fail('the connection ended'));
  cut.catch(() => undefined);
  let open = true;
  let streams = asks ? 1 : 0;
  const stream = {
    recv: { read: () => cut, readExact: () => cut },
    send: {},
  };
  const connection = {
    remoteId: () => ({ toString: () => id }),
    alpn: () => [...Buffer.from(BATCH_CHANNEL.alpn)],
    closed: () => ended.promise,
    acceptBi: () => (streams-- > 0 ? Promise.resolve(stream) : cut),
    setReceiveWindow() {},
    setMaxConcurrentBiStreams() {},
    setMaxConcurrentUniStreams() {},
    close() {
      open = false;
    },
  } as unknown as Connection;
  return {
    connection,
    open: () => open,
    end() {
      ended.resolve('');
      quiet.resolve();
    },
  };
}

function rig(t: TestContext) {
  const arrivals: unknown[] = [];
  let wake = batchDeferred<void>();
  let over = false;
  const endpoint = {
    async acceptNext() {
      while (!arrivals.length && !over) await wake.promise;
      return arrivals.shift() ?? null;
    },
    async close() {
      over = true;
      wake.resolve();
    },
  } as unknown as Endpoint;
  const server = serveIroh(
    endpoint,
    'http://127.0.0.1:1',
    false,
    undefined,
    undefined,
    { ...TRANSPORT_LIMITS, maxConnections: PLACES },
    undefined,
    { exchange: () => assert.fail('no request ends') },
  );
  const all: ReturnType<typeof visitor>[] = [];
  t.after(async () => {
    for (const each of all) each.end();
    await server.close();
  });
  return {
    open: () => all.filter((each) => each.open()).length,
    async arrive(id: string, asks = false) {
      const mine = visitor(id, asks);
      all.push(mine);
      arrivals.push({
        remoteAddr: async () => ({ kind: 'ip', addr: '127.0.0.1:4000' }),
        remoteAddrValidated: async () => true,
        accept: async () => ({ connect: async () => mine.connection }),
        refuse: async () => assert.fail('no visitor is refused'),
      });
      wake.resolve();
      wake = batchDeferred<void>();
      for (let turns = 0; turns < 20; turns++) await turn();
      return mine;
    },
  };
}

void test('a connection replaced by its buyer cannot give the same place twice', async (t) => {
  const { arrive, open } = rig(t);
  const replaced = await arrive('a'.repeat(64));
  await arrive('b'.repeat(64));
  await sleep(IROH_DEADLINES.yieldPlaceMs + 50);
  await arrive('a'.repeat(64), true);
  assert.equal(replaced.open(), false);
  assert.equal(open(), PLACES);
  await arrive('c'.repeat(64));
  assert.equal(open(), PLACES);
});
