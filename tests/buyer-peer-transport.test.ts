import assert from 'node:assert/strict';
import { test } from 'node:test';

import { sellerAddress } from '@gyblos/buyer/free-selection';
import { BUYER_TRANSPORT } from '@gyblos/config/network';
import { routeBuyerPeers } from '@gyblos/node/peer';
import { CONTROL_ALPN } from '@gyblos/protocol/constants';
import type {
  BuyerConnection,
  BuyerEndpoint,
  PeerAddress,
} from '@gyblos/protocol/peer';
import { HTTPS_FAILURES, HttpsPeerError } from '@gyblos/transport-https';
import { primaryRelayUrl } from '@gyblos/transport-iroh/endpoint';

import { HTTPS_TEST_ORIGIN } from './support/https-peer';

const alpn = [...Buffer.from(CONTROL_ALPN)];
const nodeId = '2'.repeat(64);
const seller = { nodeId, owner: 'owner', relayUrl: null, directAddresses: [] };
const web = { ...seller, httpsOrigin: HTTPS_TEST_ORIGIN };
const both = { ...web, irohAvailable: true };

function fixture(
  mode: Parameters<typeof routeBuyerPeers>[0] = BUYER_TRANSPORT.AUTO,
) {
  const seen: string[] = [];
  const closes: string[] = [];
  const failures = new Map<string, Error>();
  const identity = '3'.repeat(64);
  let remote = nodeId;
  let opened = 0;
  let closed = 0;
  const endpoint = (name: string): BuyerEndpoint => ({
    id: () => identity,
    boundSockets: () => [],
    close: async () => {
      closes.push(name);
    },
    async connect(
      address: PeerAddress,
      protocol: number[],
    ): Promise<BuyerConnection> {
      seen.push(name);
      assert.equal(address.id().toString(), nodeId);
      assert.deepEqual(protocol, alpn);
      assert.equal(
        address.httpsOrigin,
        name === 'https' ? HTTPS_TEST_ORIGIN : undefined,
      );
      const error = failures.get(name);
      if (error) throw error;
      return {
        remoteId: () => remote,
        paths: () => [],
        alpn: () => alpn,
        close: () => {
          closed++;
        },
        closed: async () => 'closed',
        closeReason: () => null,
        async openBi() {
          opened++;
          throw new Error('application stream interrupted');
        },
      };
    },
  });
  const peer = routeBuyerPeers(mode, endpoint('https'), async () =>
    endpoint('iroh'),
  );
  return {
    peer,
    seen,
    closes,
    failures,
    wrongIdentity: () => {
      remote = identity;
    },
    opened: () => opened,
    closed: () => closed,
  };
}

void test('automatic buyer dials only the route a seller advertises and closes both endpoints', async () => {
  const f = fixture();
  await f.peer.connect(sellerAddress(web, false), alpn);
  await f.peer.connect(sellerAddress(seller, false), alpn);
  assert.deepEqual(f.seen, ['https', 'iroh']);
  await f.peer.close();
  assert.deepEqual(f.closes.sort(), ['https', 'iroh']);
  await assert.rejects(f.peer.connect(sellerAddress(web, false), alpn));
});
void test('dual route prefers Iroh and falls back before sending content, preserving the next route and seller identity', async () => {
  const f = fixture();
  const address = sellerAddress(both, false);
  f.failures.set('iroh', new Error('offline'));
  await f.peer.connect(address, alpn);
  await f.peer.connect(address, alpn);
  assert.deepEqual(f.seen, ['iroh', 'https', 'https']);
  assert.equal(f.opened(), 0);
  f.failures.clear();
  f.failures.set('https', new HttpsPeerError(HTTPS_FAILURES.CONNECT));
  await f.peer.connect(address, alpn);
  assert.deepEqual(f.seen.slice(-2), ['https', 'iroh']);
  await f.peer.close();
});
void test('a disconnected application stream is never repeated on the other transport', async () => {
  const f = fixture();
  const connection = await f.peer.connect(sellerAddress(both, false), alpn);
  await assert.rejects(connection.openBi());
  assert.equal(f.opened(), 1);
  assert.deepEqual(f.seen, ['iroh']);
  await f.peer.close();
});
void test('a mismatched peer is closed before traffic without trying the other transport', async () => {
  const f = fixture();
  f.wrongIdentity();
  await assert.rejects(f.peer.connect(sellerAddress(both, false), alpn));
  assert.deepEqual(f.seen, ['iroh']);
  assert.equal(f.closed(), 1);
  await f.peer.close();
});
void test('explicit modes cannot send data to an unlisted route or downgrade on failure', async () => {
  for (const mode of [BUYER_TRANSPORT.IROH, BUYER_TRANSPORT.HTTPS]) {
    const f = fixture(mode);
    f.failures.set(mode, new Error('offline'));
    await assert.rejects(
      f.peer.connect(
        sellerAddress(mode === BUYER_TRANSPORT.HTTPS ? seller : web, false),
        alpn,
      ),
    );
    assert.deepEqual(f.seen, []);
    await assert.rejects(f.peer.connect(sellerAddress(both, false), alpn));
    assert.deepEqual(f.seen, [mode]);
    await f.peer.close();
  }
});
void test('a relay-only buyer cannot select a public HTTPS destination', () => {
  assert.throws(() => sellerAddress(web, true));
  const address = sellerAddress({ ...both, relayUrl: primaryRelayUrl() }, true);
  assert.equal(address.httpsOrigin, undefined);
  assert.deepEqual(address.directAddresses(), []);
});
