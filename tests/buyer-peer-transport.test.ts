import assert from 'node:assert/strict';
import { test } from 'node:test';

import { sellerAddress } from '@gyblos/buyer/free-selection';
import { BUYER_TRANSPORT } from '@gyblos/config/network';
import { CONTROL_CAPACITY } from '@gyblos/core/constants';
import { routeBuyerPeers } from '@gyblos/node/peer';
import { markRequestDispatch } from '@gyblos/node/request-timing';
import { CONTROL_ALPN } from '@gyblos/protocol/constants';
import type {
  BuyerConnection,
  BuyerEndpoint,
  PeerAddress,
} from '@gyblos/protocol/peer';
import { parseDiagnosticTiming } from '@gyblos/runtime/diagnostics';
import {
  createRequestTimer,
  runWithRequestTimer,
} from '@gyblos/runtime/request-timing';
import { HTTPS_FAILURES, HttpsPeerError } from '@gyblos/transport-https';
import { createControlTransport } from '@gyblos/transport-iroh/control-client';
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
  const waits = new Map<string, Promise<void>>();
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
      const wait = waits.get(name);
      if (wait) await wait;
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
    waits,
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
void test('control stops on an invalid authenticated HTTPS peer without redialing either route', async () => {
  const f = fixture();
  const target = sellerAddress(both, false);
  f.failures.set('iroh', new Error('offline'));
  const first = await f.peer.connect(target, alpn);
  first.close(0n, []);
  f.failures.clear();
  const invalid = new HttpsPeerError(HTTPS_FAILURES.PEER);
  f.failures.set('https', invalid);
  const control = createControlTransport(f.peer, target, nodeId, {
    queryMs: CONTROL_CAPACITY.queryMs,
  });
  try {
    await assert.rejects(control.exchange({}), (error) => error === invalid);
    assert.deepEqual(f.seen, ['iroh', 'https', 'https']);
    assert.equal(f.opened(), 0);
  } finally {
    await control.close();
    await f.peer.close();
  }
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

void test('the control path uses the configured default relay for a dual pin with no address hints', () => {
  const relay = primaryRelayUrl();
  const automatic = sellerAddress(both, false);
  assert.equal(automatic.httpsOrigin, HTTPS_TEST_ORIGIN);
  assert.equal(automatic.relayUrl(), relay);
  const strict = sellerAddress(both, true);
  assert.equal(strict.relayUrl(), relay);
  assert.equal(strict.httpsOrigin, undefined);
  assert.deepEqual(strict.directAddresses(), []);
  assert.equal(sellerAddress(web, false).relayUrl(), null);
  assert.equal(sellerAddress(seller, false).relayUrl(), null);
});

void test('private timing distinguishes both dial attempts and the cached route without copying endpoint or error text', async () => {
  const f = fixture();
  const address = sellerAddress(both, false);
  f.failures.set('iroh', new Error('dial-private-canary'));
  const timer = createRequestTimer(() => f.seen.length * 5);
  try {
    await runWithRequestTimer(timer, async () => {
      await f.peer.connect(address, alpn);
      await f.peer.connect(address, alpn);
    });
    const timing = timer.seal('STEP_OK');
    assert.ok(timing);
    assert.deepEqual(timing.steps.slice(0, -1), [
      { phase: 'connect-iroh', code: 'STEP_FAILED', durationMs: 5 },
      { phase: 'connect-https', code: 'STEP_OK', durationMs: 5 },
      { phase: 'connect-https', code: 'STEP_OK', durationMs: 5 },
    ]);
    assert.equal(timing.transport, undefined);
    assert.deepEqual(parseDiagnosticTiming(timing), timing);
    const text = JSON.stringify(timing);
    for (const value of [
      'dial-private-canary',
      HTTPS_TEST_ORIGIN,
      nodeId,
      CONTROL_ALPN,
    ])
      assert.equal(text.includes(value), false);
  } finally {
    await f.peer.close();
  }
});

void test('a timed-out first path is measured once even if the discarded peer connects after fallback', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const f = fixture();
  let resume!: () => void;
  f.waits.set(
    'iroh',
    new Promise<void>((resolve) => {
      resume = resolve;
    }),
  );
  const timer = createRequestTimer(Date.now);
  try {
    const attempt = runWithRequestTimer(timer, () =>
      f.peer.connect(sellerAddress(both, false), alpn),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    const spent = Math.ceil(CONTROL_CAPACITY.queryMs / 3);
    t.mock.timers.tick(spent);
    await attempt;
    resume();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(f.seen, ['iroh', 'https']);
    assert.equal(f.closed(), 1);
    assert.equal(f.opened(), 0);
    assert.deepEqual(timer.seal('STEP_OK')?.steps.slice(0, -1), [
      { phase: 'connect-iroh', code: 'STEP_TIMEOUT', durationMs: spent },
      { phase: 'connect-https', code: 'STEP_OK', durationMs: 0 },
    ]);
  } finally {
    resume();
    await f.peer.close();
  }
});

void test('parallel dials keep their timing separate and classify a cancelled attempt', async () => {
  const f = fixture();
  const left = createRequestTimer(() => 0);
  const right = createRequestTimer(() => 0);
  const error = new DOMException('private cancellation', 'AbortError');
  f.failures.set('https', error);
  try {
    await Promise.all([
      runWithRequestTimer(left, () =>
        f.peer.connect(sellerAddress(seller, false), alpn),
      ),
      runWithRequestTimer(right, () =>
        assert.rejects(
          f.peer.connect(sellerAddress(web, false), alpn),
          (cause) => cause === error,
        ),
      ),
    ]);
    assert.deepEqual(left.seal('STEP_OK')?.steps.slice(0, -1), [
      { phase: 'connect-iroh', code: 'STEP_OK', durationMs: 0 },
    ]);
    assert.deepEqual(right.seal('STEP_ABORTED')?.steps.slice(0, -1), [
      { phase: 'connect-https', code: 'STEP_ABORTED', durationMs: 0 },
    ]);
  } finally {
    await f.peer.close();
  }
});

void test('broken timing never changes the chosen route or replaces the peer failure', async () => {
  for (const method of ['now', 'step', 'route', 'mark'] as const) {
    const f = fixture();
    let attempted = false;
    const timer = createRequestTimer();
    timer[method] = () => {
      attempted = true;
      throw new Error('timing failed');
    };
    try {
      const address = sellerAddress(both, false);
      await runWithRequestTimer(timer, async () => {
        await f.peer.connect(address, alpn);
        markRequestDispatch({ route: 'iroh-direct', relayUrl: null });
        const error = new HttpsPeerError(HTTPS_FAILURES.PEER);
        f.failures.set('https', error);
        await assert.rejects(
          f.peer.connect(sellerAddress(web, false), alpn),
          (cause) => cause === error,
        );
      });
      assert.equal(attempted, true);
      assert.deepEqual(f.seen, ['iroh', 'https']);
    } finally {
      await f.peer.close();
    }
  }
});
