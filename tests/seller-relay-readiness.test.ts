import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';

import * as adapter from '@gyblos/transport-iroh/endpoint';

import { endpoint } from './support/native-fixture';
import {
  NATIVE_CAPABILITY,
  NATIVE_TEST_OPTIONS,
  waitFor,
} from './support/native-runtime';

function listener(initial: boolean, opened = 1, closed = 0) {
  const relay = 'https://relay.example.com';
  let stopped = 0;
  let checks = 0;
  let announce: ((urls: string[]) => void) | undefined;
  const address = {
    relayUrl: () => {
      checks++;
      return initial ? relay : null;
    },
  };
  return {
    addr: () => address,
    stats: () => ({
      'socket:relay_conns_success': { value: opened, description: '' },
      'socket:relay_conns_closed': { value: closed, description: '' },
    }),
    registered: () => {
      opened++;
      announce?.([relay]);
    },
    watchHomeRelay(next: (urls: string[]) => void) {
      announce = next;
      return {
        async stop() {
          stopped++;
        },
      };
    },
    announce: (available: boolean) => announce?.(available ? [relay] : []),
    native: (error: Error | null) => {
      assert.ok(announce);
      Reflect.apply(announce, undefined, [error, [relay]]);
    },
    stopped: () => stopped,
    checks: () => checks,
  };
}

void test('a selected URL alone never makes a seller reachable', async () => {
  for (const waiting of [listener(true, 0), listener(false, 2, 2)]) {
    const ready = adapter.waitForHomeRelay(waiting, 35);
    waiting.announce(true);
    await assert.rejects(ready, /deadline/i);
    assert.equal(waiting.stopped(), 1);
  }
});

void test('a seller becomes available only after a live relay connection', async () => {
  const waiting = listener(false, 1, 1);
  const ready = adapter.waitForHomeRelay(waiting, 1000);
  waiting.announce(true);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(waiting.stopped(), 0);
  waiting.registered();
  await ready;
  assert.equal(waiting.stopped(), 1);
});

void test('seller sees an already selected Iroh relay and releases the readiness subscription', async () => {
  const ready = listener(true);
  await adapter.waitForHomeRelay(ready, 100);
  assert.equal(ready.stopped(), 1);
  assert.equal(ready.checks(), 1);
});

void test('seller waits through empty relay updates until a relay is connected', async () => {
  const waiting = listener(false);
  const ready = adapter.waitForHomeRelay(waiting, 1000);
  waiting.announce(false);
  await Promise.resolve();
  assert.equal(waiting.stopped(), 0);
  waiting.announce(true);
  await ready;
  assert.equal(waiting.stopped(), 1);
});

void test('relay readiness accepts the native error-first callback only after a successful update', async () => {
  const waiting = listener(false);
  const operation = adapter.waitForHomeRelay(waiting, 100);
  waiting.native(new Error('synthetic relay error'));
  await Promise.resolve();
  assert.equal(waiting.stopped(), 0);
  waiting.native(null);
  await operation;
  assert.equal(waiting.stopped(), 1);
});

void test('relay timeout keeps its original outcome and reports a failed release separately', async () => {
  const waiting = listener(false);
  let cleanup = 0;
  const relay = {
    ...waiting,
    watchHomeRelay: () => ({
      async stop() {
        throw new Error('synthetic cleanup failure');
      },
    }),
  };
  await assert.rejects(
    adapter.waitForHomeRelay(relay, 10, () => {
      cleanup++;
    }),
    /deadline/i,
  );
  assert.equal(cleanup, 1);
});

void test('relay timeout cancels the watcher before handing the seller back to HTTPS', async () => {
  const waiting = listener(false);
  await assert.rejects(adapter.waitForHomeRelay(waiting, 20), /deadline/i);
  assert.equal(waiting.stopped(), 1);
  waiting.announce(true);
  assert.equal(waiting.stopped(), 1);
});

void test(
  'a responsive relay probe without an accepted native connection stays offline',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const { Endpoint, RelayMode, RelayMap } = NATIVE_CAPABILITY.sdk!;
    const server = createServer((_request, response) => {
      response.writeHead(200).end();
    });
    let refusals = 0;
    server.on('upgrade', (_request, socket) => {
      refusals++;
      socket.end('HTTP/1.1 503 Unavailable\r\nConnection: close\r\n\r\n');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const map = RelayMap.empty();
    map.insert({ url: 'http://127.0.0.1:' + address.port + '/' });
    const builder = Endpoint.builder();
    builder.applyMinimal();
    builder.relayMode(RelayMode.custom(map));
    builder.bindAddr('127.0.0.1:0');
    const local = await builder.bind();
    t.after(() => local.close());
    await waitFor(() => refusals > 0, 10000, 'a refused local relay handshake');
    assert.ok(local.addr().relayUrl());
    await assert.rejects(adapter.waitForHomeRelay(local, 40), /deadline/i);
  },
);

void test(
  'a native Iroh seller with no relays can close after its startup deadline',
  NATIVE_TEST_OPTIONS,
  async () => {
    const local = await endpoint();
    try {
      await assert.rejects(adapter.waitForHomeRelay(local, 35), /deadline/i);
    } finally {
      await local.close();
    }
  },
);
