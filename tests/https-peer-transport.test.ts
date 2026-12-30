import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createRouteTracker } from '@gyblos/core/telemetry';
import { timingSummary } from '@gyblos/node-app/buyer-chat-timing';
import { markRequestDispatch } from '@gyblos/node/request-timing';
import { CONTROL_ALPN, FREE_STREAM } from '@gyblos/protocol/constants';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';
import { EXECUTION_ROUTES } from '@gyblos/protocol/telemetry';
import {
  createRequestTimer,
  runWithRequestTimer,
} from '@gyblos/runtime/request-timing';
import { createHttpsBuyer, httpsDestination } from '@gyblos/transport-https';
import {
  observedRoute,
  relayOnlyAllows,
  selectedRoute,
} from '@gyblos/transport-iroh/paths';

import { withHome } from './support/cut-process';
import {
  HTTPS_TEST_ORIGIN,
  peerIdentity,
  peerPair,
} from './support/https-peer';

const alpn = [...Buffer.from(CONTROL_ALPN)];

void test('HTTPS binds both peers and reuses one authenticated connection for independent streams', () =>
  withHome(async (home) => {
    const pair = await peerPair(home);
    const { server, client, destination, buyer, seller } = pair;
    try {
      assert.deepEqual(server.addr().directAddresses(), []);
      assert.equal(server.addr().relayUrl(), null);
      const connecting = client.connect(destination, alpn);
      const incoming = await server.acceptNext();
      assert.ok(incoming);
      assert.equal((await incoming.remoteAddr()).kind, 'ip');
      assert.equal(await incoming.remoteAddrValidated(), true);
      const [remote, local] = await Promise.all([
        (await incoming.accept()).connect(),
        connecting,
      ]);
      assert.equal(remote.remoteId().toString(), buyer.nodeId);
      assert.equal(local.remoteId().toString(), seller.nodeId);
      assert.deepEqual(remote.alpn(), alpn);
      assert.equal(selectedRoute(local), 'https');
      assert.equal(selectedRoute(remote), 'https');
      assert.equal(relayOnlyAllows(local), false);
      assert.equal(relayOnlyAllows(remote), false);
      const path = createRouteTracker(() => selectedRoute(remote)).path();
      assert.deepEqual(path, {
        route: EXECUTION_ROUTES.UNKNOWN,
        routeChanged: false,
      });
      const timer = createRequestTimer();
      runWithRequestTimer(timer, () =>
        markRequestDispatch({
          route: observedRoute(local),
          relayUrl: 'https://relay.example.com/private-canary',
        }),
      );
      const timing = timer.seal('STEP_OK');
      assert.ok(timing);
      assert.equal(timing.transport, 'https');
      assert.equal(timing.relay, undefined);
      const summary = timingSummary(timing);
      assert.match(summary, /via https/);
      assert.doesNotMatch(
        summary,
        /iroh-direct|canary|127\.0\.0\.1|example\.com/,
      );
      for (const value of [1, 2, 3]) {
        const [sent, received] = await Promise.all([
          local.openBi(),
          remote.acceptBi(),
        ]);
        await sent.send.writeAll([value]);
        await sent.send.finish();
        assert.deepEqual(await received.recv.readToEnd(2), [value]);
        await received.send.writeAll([value, value]);
        await received.send.finish();
        assert.deepEqual(await sent.recv.readToEnd(2), [value, value]);
      }
      local.close(0n, []);
      await remote.closed();
      await assert.rejects(remote.acceptBi());
    } finally {
      await pair.close();
    }
  }));

void test(
  'HTTPS retains both admitted window streams until the seller starts reading',
  { timeout: 10000 },
  () =>
    withHome(async (home) => {
      const pair = await peerPair(home, [SESSION_BLOCKS.windowAlpn]);
      try {
        const connecting = pair.client.connect(pair.destination, [
          ...Buffer.from(SESSION_BLOCKS.windowAlpn),
        ]);
        const incoming = await pair.server.acceptNext();
        assert.ok(incoming);
        const [seller, buyer] = await Promise.all([
          (await incoming.accept()).connect(),
          connecting,
        ]);
        seller.setMaxConcurrentBiStreams(2n);
        const first = await buyer.openBi();
        const second = await buyer.openBi();
        for (const [sent, id] of [
          [first, 1],
          [second, 2],
        ] as const) {
          await sent.send.writeAll([id]);
          await sent.send.finish();
          const received = await seller.acceptBi();
          assert.deepEqual(await received.recv.readToEnd(1), [id]);
          await received.send.finish();
          assert.deepEqual(await sent.recv.readToEnd(1), []);
        }
      } finally {
        await pair.close();
      }
    }),
);

void test('HTTPS refuses an identity mismatch before exchanging application bytes', () =>
  withHome(async (home) => {
    const pair = await peerPair(home);
    const other = await peerIdentity();
    const wrong = httpsDestination(other.nodeId, HTTPS_TEST_ORIGIN);
    const impostor = createHttpsBuyer(
      { ...pair.buyer, signer: other.signer },
      pair.dial,
    );
    try {
      for (const [client, target] of [
        [pair.client, wrong],
        [impostor, pair.destination],
      ] as const) {
        const refused = assert.rejects(client.connect(target, alpn));
        const request = await pair.server.acceptNext();
        assert.ok(request);
        await assert.rejects((await request.accept()).connect());
        await refused;
      }
    } finally {
      await impostor.close();
      await pair.close();
    }
  }));

void test('HTTPS refuses services that the seller does not offer and wakes pending accepts on close', () =>
  withHome(async (home) => {
    const pair = await peerPair(home);
    try {
      const refused = assert.rejects(
        pair.client.connect(pair.destination, [
          ...Buffer.from(FREE_STREAM.alpn),
        ]),
      );
      const incoming = await pair.server.acceptNext();
      assert.ok(incoming);
      await assert.rejects((await incoming.accept()).connect());
      await refused;
      const pending = pair.server.acceptNext();
      await pair.server.close();
      assert.equal(await pending, null);
      await assert.rejects(pair.client.connect(pair.destination, alpn));
    } finally {
      await pair.close();
    }
  }));
