import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Connection } from '@number0/iroh';

import { TRANSPORT_LIMITS, type TransportLimits } from '@gyblos/config';
import { bounded } from '@gyblos/node/operation';
import { createSellerStops } from '@gyblos/node/stopped-generation';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { BATCH_STREAM } from '@gyblos/protocol/batch-stream';
import { GYBLOS_ALPN } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  PAYMENT_SESSION,
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';
import { SESSION_STOP } from '@gyblos/protocol/session-stop';
import { SESSION_TOP_UP } from '@gyblos/protocol/session-top-up';
import {
  BatchClientError,
  createBatchChannelClient,
} from '@gyblos/transport-iroh/batch-client';
import type { BatchChannelService } from '@gyblos/transport-iroh/batch-server';
import { createSessionStopClient } from '@gyblos/transport-iroh/batch-stop-client';
import { createSessionTopUpClient } from '@gyblos/transport-iroh/batch-top-up-client';
import {
  IROH_DEADLINES,
  SILENT_CONNECTIONS,
} from '@gyblos/transport-iroh/constants';
import { serveIroh } from '@gyblos/transport-iroh/iroh-server';

import { batchDeferred } from './support/batch-deferred';
import { batchStreamFixture } from './support/batch-stream-fixture';
import { endpoint, within } from './support/native-fixture';
import { NATIVE_TEST_OPTIONS } from './support/native-runtime';
import { until } from './support/rpc-route';

const ALPNS = [
  BATCH_CHANNEL.alpn,
  SESSION_STOP.alpn,
  SESSION_TOP_UP.alpn,
  GYBLOS_ALPN,
];

async function crowd(
  t: TestContext,
  places: number,
  buyers: number,
  limits: Partial<TransportLimits> = {},
) {
  const { request, value, bill } = await batchStreamFixture();
  assert.ok(request.method === BATCH_METHODS.EXECUTE);
  const { channelId, requestId, quote } = request.params;
  const held = new Map<string, ReturnType<typeof batchDeferred<void>>>();
  const stops = createSellerStops();
  const channels = new Set<string>();
  const open = {
    snapshot: {
      channelId,
      state: SESSION_STATES.OPEN,
      expiresAt: 1,
      cumulativeAtomic: '0',
      reservedAtomic: '0',
    },
  };
  const service: BatchChannelService = {
    stop: stops.stop,
    running: stops.running,
    channelOpen: (peer) => channels.has(peer),
    topUp: async ({ depositAtomic }) => depositAtomic,
    exchange: (asked, peer, signal, onDelta) =>
      stops.run(asked, peer, async () => {
        if (asked.method === BATCH_METHODS.APPROVE)
          return {
            snapshot: {
              ...open.snapshot,
              cumulativeAtomic: bill.cumulativeAtomic,
            },
          };
        if (asked.method !== BATCH_METHODS.EXECUTE) return open;
        const wait = held.get(peer);
        if (wait) await bounded(wait.promise, signal);
        await onDelta?.(value.text, BATCH_STREAM.events.DELTA);
        return { value, bill };
      }),
  };
  const seller = await endpoint(undefined, ALPNS);
  const sellerId = seller.id().toString();
  const server = serveIroh(
    seller,
    'http://127.0.0.1:1',
    false,
    undefined,
    undefined,
    { ...TRANSPORT_LIMITS, ...limits, maxConnections: places },
    undefined,
    service,
  );
  const peers = await Promise.all(
    Array.from({ length: buyers }, () => endpoint(undefined, ALPNS)),
  );
  const snapshot: BatchChannelRequest = {
    version: BATCH_CHANNEL.version,
    requestId: 'ef'.repeat(16),
    method: BATCH_METHODS.SNAPSHOT,
    params: { channelId },
  };
  const approval: BatchChannelRequest = {
    ...snapshot,
    method: BATCH_METHODS.APPROVE,
    params: {
      bill,
      voucher: {
        channelId,
        maxClaimableAmount: bill.cumulativeAtomic,
        expiresAt: PAYMENT_SESSION.voucherExpiry,
        signature: '1'.repeat(64),
      },
    },
  };
  const all = peers.map((peer) => {
    const id = peer.id().toString();
    const paid = createBatchChannelClient(peer, seller.addr(), sellerId, {
      now: () => quote.offer.issuedAt,
    });
    const stopping = createSessionStopClient(peer, seller.addr(), sellerId);
    const topUp = createSessionTopUpClient(peer, seller.addr(), sellerId);
    return {
      ask: () => paid.exchange(request),
      sign: () => within(paid.exchange(approval)),
      visit: () => within(paid.exchange(snapshot)),
      connect: (alpn: string = BATCH_CHANNEL.alpn) =>
        peer.connect(seller.addr(), [...Buffer.from(alpn)]),
      stop: () => within(stopping.stop({ channelId, requestId })),
      openChannel: () => channels.add(id),
      recharge: () =>
        within(
          topUp.topUp({
            channelId,
            depositAtomic: '20000',
            amountAtomic: '10000',
            transaction: 'AA==',
          }),
        ),
      hold: () => held.set(id, batchDeferred<void>()),
      answer: () => held.get(id)?.resolve(),
      running: () => stops.running(id),
      async close() {
        held.get(id)?.resolve();
        stopping.close();
        topUp.close();
        await paid.close();
        await peer.close();
      },
    };
  });
  t.after(async () => {
    for (const buyer of all) await buyer.close();
    await server.close();
  });
  return all;
}

const isClosed = (connection: Connection) => connection.closeReason() !== null;
const quiet = () => sleep(IROH_DEADLINES.yieldPlaceMs + 200);

void test(
  'a buyer stops its answer while other buyers hold every other place',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const buyers = await crowd(
      t,
      TRANSPORT_LIMITS.maxConnections,
      TRANSPORT_LIMITS.maxConnections,
    );
    const [buyer, ...recent] = buyers;
    for (const other of recent) assert.ok((await other.visit()).result);
    buyer!.hold();
    const answer = buyer!.ask();
    await until(() => buyer!.running());
    assert.equal(await buyer!.stop(), true);
    buyer!.answer();
    assert.ok((await within(answer)).result);
  },
);

void test(
  'a new buyer takes the place of the connection that has been quiet longest',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const [first, second, newcomer] = await crowd(t, 2, 3);
    const oldest = await first!.connect();
    await sleep(50);
    const kept = await second!.connect();
    await quiet();
    assert.ok((await newcomer!.visit()).result);
    await until(() => isClosed(oldest));
    assert.equal(isClosed(kept), false);
    assert.ok((await newcomer!.visit()).result);
  },
);

void test(
  'connections that wait for their first request take no place from a new buyer',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const { perBuyer } = SILENT_CONNECTIONS;
    const [first, second, newcomer, late] = await crowd(t, 2, 4);
    const oldest = await first!.connect();
    await quiet();
    const other = await second!.connect();
    await quiet();
    const waiting: Connection[] = [];
    while (waiting.length < perBuyer) waiting.push(await first!.connect());
    await quiet();
    assert.deepEqual([oldest, other, ...waiting].map(isClosed), [
      false,
      false,
      ...waiting.map(() => false),
    ]);
    assert.ok((await newcomer!.visit()).result);
    await until(() => isClosed(oldest));
    assert.equal(isClosed(other), false);
    await quiet();
    assert.ok((await late!.visit()).result);
    await until(() => isClosed(other));
    assert.deepEqual(
      waiting.map(isClosed),
      waiting.map(() => false),
    );
    await quiet();
    assert.ok((await first!.visit()).result);
  },
);

void test(
  'an answer in progress never gives its place',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const [signing, running, newcomer] = await crowd(t, 2, 3);
    assert.ok((await within(signing!.ask())).result);
    running!.hold();
    const answer = running!.ask();
    await until(() => running!.running());
    await quiet();
    await assert.rejects(newcomer!.visit());
    running!.answer();
    assert.ok((await within(answer)).result);
    await quiet();
    await assert.rejects(newcomer!.visit());
  },
);

void test(
  'a connection can give its place again once the buyer signed its bill',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const [signing, newcomer] = await crowd(t, 1, 2);
    assert.ok((await within(signing!.ask())).result);
    await quiet();
    await assert.rejects(newcomer!.visit());
    assert.ok((await signing!.sign()).result);
    await quiet();
    assert.ok((await newcomer!.visit()).result);
  },
);

void test(
  'a visitor without request quota is refused before any quiet connection is closed',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const [first, second, visitor] = await crowd(t, 2, 3, {
      requestsPerWindow: 0,
    });
    const quieted = [await first!.connect(), await second!.connect()];
    await quiet();
    const refused = await visitor!.connect(GYBLOS_ALPN);
    await until(() => isClosed(refused));
    assert.deepEqual(quieted.map(isClosed), [false, false]);
  },
);

void test(
  'a stop connection has no place to give and stays open when the seller is full',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const [first, second, newcomer] = await crowd(t, 2, 3);
    first!.hold();
    second!.hold();
    const answers = [first!.ask(), second!.ask()];
    await until(() => first!.running() && second!.running());
    const stopping = await first!.connect(SESSION_STOP.alpn);
    await quiet();
    await assert.rejects(newcomer!.visit());
    assert.equal(isClosed(stopping), false);
    first!.answer();
    second!.answer();
    for (const answer of answers) assert.ok((await within(answer)).result);
  },
);

void test(
  'a recharge connection is refused without an open channel and never takes a place',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const [stranger, buyer, newcomer] = await crowd(t, 1, 3);
    const refused = await stranger!.connect(SESSION_TOP_UP.alpn);
    await until(() => isClosed(refused));
    buyer!.openChannel();
    const recharging = await buyer!.connect(SESSION_TOP_UP.alpn);
    assert.ok((await newcomer!.visit()).result);
    assert.equal(isClosed(recharging), false);
  },
);

void test(
  'a buyer with an open channel recharges while every place is answering',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const [first, second, buyer, stranger] = await crowd(t, 2, 4);
    first!.hold();
    second!.hold();
    const answers = [first!.ask(), second!.ask()];
    await until(() => first!.running() && second!.running());
    buyer!.openChannel();
    assert.equal(await buyer!.recharge(), '20000');
    await assert.rejects(stranger!.recharge());
    first!.answer();
    second!.answer();
    for (const answer of answers) assert.ok((await within(answer)).result);
  },
);

void test(
  'a buyer that finds every turn and every wait taken is told the seller is busy and keeps its connection',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const { maxConcurrent } = TRANSPORT_LIMITS;
    const buyers = await crowd(t, 8, 2 * maxConcurrent + 1);
    const running = buyers.slice(0, maxConcurrent);
    const late = buyers.at(-1)!;
    assert.ok((await late.visit()).result);
    for (const buyer of running) buyer.hold();
    const answers = running.map((buyer) => buyer.ask());
    await until(() => running.every((buyer) => buyer.running()));
    const waiting = buyers.slice(maxConcurrent, -1).map((buyer) =>
      buyer.visit().then(
        () => assert.fail('A wait ends before a turn is free.'),
        (error: unknown) => error,
      ),
    );
    await sleep(100);
    const busy = (code: string) => (error: unknown) =>
      error instanceof BatchClientError && error.remote && error.code === code;
    await assert.rejects(late.visit(), busy(SESSION_CODES.BUSY));
    await assert.rejects(late.ask(), busy(PAID_EXECUTION_CODES.BUSY));
    assert.equal(late.running(), false);
    for (const error of await Promise.all(waiting))
      assert.ok(busy(SESSION_CODES.BUSY)(error), String(error));
    for (const buyer of running) buyer.answer();
    for (const answer of answers) assert.ok((await within(answer)).result);
    assert.ok((await within(late.ask())).result);
  },
);

void test(
  'a seller with several answers at once stops each one and gives only a quiet place',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const answers = 3;
    const buyers = await crowd(t, answers + 1, answers + 3, {
      maxConcurrent: answers * 2,
    });
    const answering = buyers.slice(0, answers);
    const [recent, newcomer, late] = buyers.slice(answers);
    const running = [];
    for (const buyer of answering) {
      buyer.hold();
      running.push(buyer.ask());
      await until(() => buyer.running());
    }
    const quieted = await recent!.connect();
    await quiet();
    assert.ok((await newcomer!.visit()).result);
    await until(() => isClosed(quieted));
    await assert.rejects(late!.visit());
    for (const buyer of answering) {
      assert.equal(await buyer.stop(), true);
      buyer.answer();
    }
    for (const answer of running) assert.ok((await within(answer)).result);
  },
);
