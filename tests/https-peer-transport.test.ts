import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CONTROL_ALPN, FREE_STREAM } from '@gyblos/protocol/constants';
import { createHttpsBuyer, httpsDestination } from '@gyblos/transport-https';
import { TRANSPORT_ROUTES } from '@gyblos/transport-iroh/constants';
import { selectedRoute } from '@gyblos/transport-iroh/paths';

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
      assert.equal(selectedRoute(local), TRANSPORT_ROUTES.DIRECT);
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
