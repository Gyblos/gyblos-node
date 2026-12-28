import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Connection } from '@number0/iroh';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import { bounded } from '@gyblos/node/operation';
import { createSellerStops } from '@gyblos/node/stopped-generation';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { BATCH_STREAM } from '@gyblos/protocol/batch-stream';
import { SESSION_STOP } from '@gyblos/protocol/session-stop';
import { createBatchChannelClient } from '@gyblos/transport-iroh/batch-client';
import type { BatchChannelService } from '@gyblos/transport-iroh/batch-server';
import { createSessionStopClient } from '@gyblos/transport-iroh/batch-stop-client';
import { HTTP_OVER_IROH } from '@gyblos/transport-iroh/constants';
import { serveIroh } from '@gyblos/transport-iroh/iroh-server';

import { batchDeferred } from './support/batch-deferred';
import { batchStreamFixture } from './support/batch-stream-fixture';
import { endpoint, within } from './support/native-fixture';
import { NATIVE_TEST_OPTIONS } from './support/native-runtime';
import { until } from './support/rpc-route';

const PLACES = 3;
const HELD_MS = 300;
const LEAVE_MS = 2_000;
const ALPNS = [BATCH_CHANNEL.alpn, SESSION_STOP.alpn];

async function executeRequest() {
  const { request, value, bill } = await batchStreamFixture();
  assert.ok(request.method === BATCH_METHODS.EXECUTE);
  const { channelId, requestId, quote } = request.params;
  return {
    request,
    reply: { value, bill },
    target: { channelId, requestId },
    issuedAt: quote.offer.issuedAt,
  };
}

async function fullSeller(
  t: TestContext,
  maxPeers: number = TRANSPORT_LIMITS.maxPeers,
) {
  const { request, reply, target, issuedAt } = await executeRequest();
  const answer = batchDeferred<void>();
  const stops = createSellerStops();
  let running = 0;
  let received = 0;
  let starting: Promise<void> | undefined;
  let ending: Promise<void> | undefined;
  const service: BatchChannelService = {
    stop: stops.stop,
    running: stops.running,
    async exchange(asked, peer, signal, onDelta) {
      received++;
      await starting;
      return stops.run(asked, peer, async () => {
        running++;
        await bounded(answer.promise, signal).finally(() => ending);
        await onDelta?.(reply.value.text, BATCH_STREAM.events.DELTA);
        return reply;
      });
    },
  };
  const seller = await endpoint(undefined, ALPNS);
  const server = serveIroh(
    seller,
    'http://127.0.0.1:1',
    false,
    undefined,
    undefined,
    { ...TRANSPORT_LIMITS, maxConnections: PLACES, maxPeers },
    undefined,
    service,
  );
  const peers = await Promise.all(
    Array.from({ length: PLACES + 1 }, () => endpoint(undefined, ALPNS)),
  );
  const sellerId = seller.id().toString();
  const [buyer, ...strangers] = peers;
  assert.ok(buyer);
  const paid = createBatchChannelClient(buyer, seller.addr(), sellerId, {
    now: () => issuedAt,
  });
  let stopConnections = 0;
  const stopping = createSessionStopClient(
    {
      id: () => buyer.id(),
      connect: (destination: ReturnType<typeof seller.addr>, alpn) => {
        stopConnections++;
        return buyer.connect(destination, alpn);
      },
    },
    seller.addr(),
    sellerId,
  );
  t.after(async () => {
    answer.resolve();
    stopping.close();
    await paid.close();
    for (const peer of peers) await peer.close();
    await server.close();
  });
  return {
    buyer,
    strangers,
    paid,
    stopping,
    target,
    answer,
    request,
    running: () => running,
    received: () => received,
    stopConnections: () => stopConnections,
    startAfter: (start: Promise<void>) => {
      starting = start;
    },
    endAfter: (end: Promise<void>) => {
      ending = end;
    },
    connect: (peer: (typeof peers)[number], alpn: string) =>
      peer.connect(seller.addr(), [...Buffer.from(alpn)]),
  };
}

const left = (connection: Connection, milliseconds: number) =>
  Promise.race([
    connection.closed().then(
      () => true,
      () => true,
    ),
    sleep(milliseconds, false),
  ]);

const refused = (connection: Connection) =>
  within(
    connection.closed().then(
      () => true,
      () => true,
    ),
  );

void test(
  'a stop connection from a buyer without an answer running is refused and takes no place',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const { strangers, connect, paid, request, answer, running } =
      await fullSeller(t);
    for (const stranger of strangers)
      assert.equal(
        await refused(await connect(stranger, SESSION_STOP.alpn)),
        true,
      );
    const reply = paid.exchange(request);
    await until(() => running() === 1);
    answer.resolve();
    assert.ok((await within(reply)).result);
  },
);

void test(
  'a buyer stops its own answer while every place of the seller is taken',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const {
      strangers,
      connect,
      paid,
      request,
      target,
      stopping,
      answer,
      running,
    } = await fullSeller(t);
    const reply = paid.exchange(request);
    await until(() => running() === 1);
    for (const stranger of strangers.slice(1))
      await connect(stranger, BATCH_CHANNEL.alpn);
    assert.equal(
      await refused(await connect(strangers[0]!, BATCH_CHANNEL.alpn)),
      true,
    );
    assert.equal(await within(stopping.stop(target)), true);
    answer.resolve();
    assert.ok((await within(reply)).result);
  },
);

void test(
  'a notice sent before the answer starts is not final, and the next one stops it',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const { paid, request, target, stopping, answer, running } =
      await fullSeller(t);
    assert.equal(await within(stopping.stop(target)), false);
    const reply = paid.exchange(request);
    await until(() => running() === 1);
    assert.equal(await within(stopping.stop(target)), true);
    answer.resolve();
    assert.ok((await within(reply)).result);
    await until(async () => !(await stopping.stop(target)));
  },
);

void test(
  'notices that wait for the seller to start the answer share one connection',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const { paid, request, target, stopping, answer, ...f } =
      await fullSeller(t);
    const start = batchDeferred<void>();
    f.startAfter(start.promise);
    const reply = paid.exchange(request);
    await until(() => f.received() === 1);
    for (let notice = 0; notice < 10; notice++)
      assert.equal(await within(stopping.stop(target)), false);
    assert.equal(f.stopConnections(), 1);
    start.resolve();
    await until(() => f.running() === 1);
    assert.equal(await within(stopping.stop(target)), true);
    assert.equal(f.stopConnections(), 1);
    answer.resolve();
    assert.ok((await within(reply)).result);
  },
);

void test(
  'a stop connection ends with the connection of its question and frees that buyer',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const { strangers, connect, paid, request, answer } = await fullSeller(
      t,
      1,
    );
    const [stranger] = strangers;
    assert.ok(stranger);
    const question = await connect(stranger, BATCH_CHANNEL.alpn);
    const half = await question.openBi();
    await half.send.writeAll([0, 0]);
    let notice = await connect(stranger, SESSION_STOP.alpn);
    await until(async () => {
      if (!(await left(notice, HELD_MS))) return true;
      notice = await connect(stranger, SESSION_STOP.alpn);
      return false;
    });
    question.close(HTTP_OVER_IROH.streamCloseCode, []);
    assert.equal(await left(notice, LEAVE_MS), true);
    const reply = paid.exchange(request);
    answer.resolve();
    assert.ok((await within(reply)).result);
  },
);

void test(
  'a stop connection also ends when the seller finishes a question after its connection',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const { buyer, connect, paid, request, running, ...f } =
      await fullSeller(t);
    const end = batchDeferred<void>();
    f.endAfter(end.promise);
    const reply = paid.exchange(request).catch(() => undefined);
    await until(() => running() === 1);
    const notice = await connect(buyer, SESSION_STOP.alpn);
    await paid.close();
    await reply;
    assert.equal(await left(notice, HELD_MS), false);
    end.resolve();
    assert.equal(await left(notice, LEAVE_MS), true);
  },
);

void test('only a buyer with an execution in progress has an answer running', async () => {
  const { request } = await executeRequest();
  const snapshot: BatchChannelRequest = {
    version: BATCH_CHANNEL.version,
    requestId: request.requestId,
    method: BATCH_METHODS.SNAPSHOT,
    params: { channelId: request.params.channelId },
  };
  const stops = createSellerStops();
  assert.equal(stops.running('buyer'), false);
  await stops.run(snapshot, 'buyer', async () =>
    assert.equal(stops.running('buyer'), false),
  );
  await stops.run(request, 'buyer', async () => {
    assert.equal(stops.running('buyer'), true);
    assert.equal(stops.running('stranger'), false);
  });
  assert.equal(stops.running('buyer'), false);
});
