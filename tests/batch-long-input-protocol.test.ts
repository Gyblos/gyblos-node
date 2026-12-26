import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  parseBatchChannelRequest,
  requiresLongInput,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import {
  FREE_CHAT_ROLES,
  FREE_EXECUTION,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import { encodeControlFrame } from '@gyblos/protocol/control-framing';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { EXECUTION_ROUTES } from '@gyblos/protocol/telemetry';
import { createBatchChannelClient } from '@gyblos/transport-iroh/batch-client';
import { ingressTime } from '@gyblos/transport-iroh/batch-ingress';
import {
  routedBatchService,
  serveBatchChannelStream,
  type BatchStreamLimits,
} from '@gyblos/transport-iroh/batch-server';
import type { ControlStream } from '@gyblos/transport-iroh/control-io';

import { batchLoopback } from './support/batch-loopback';
import { batchStreamFixture } from './support/batch-stream-fixture';

const MIB = 1_048_576;
const STANDARD = 262_144;
const LINE = 'const value = "quoted";\n';

type Execution = Extract<
  BatchChannelRequest,
  { method: typeof BATCH_METHODS.EXECUTE }
>;
type Fixture = Awaited<ReturnType<typeof batchStreamFixture>>;

const code = (bytes: number) =>
  LINE.repeat(Math.ceil(bytes / LINE.length)).slice(0, bytes);

function asking(f: Fixture, content: string): Execution {
  return {
    ...f.request,
    params: {
      ...f.request.params,
      input: {
        ...f.request.params.input,
        messages: [{ role: FREE_CHAT_ROLES.USER, content }],
      },
    },
  };
}

const fixture = () =>
  batchStreamFixture(REASONING_LEVELS.OFF, {
    maxTokens: 32,
    contextTokens: STANDARD,
  });

async function wired(t: TestContext, f: Fixture, received: string[]) {
  const wire = await batchLoopback(
    {
      exchange: async (request) => {
        assert.equal(request.method, BATCH_METHODS.EXECUTE);
        if (request.method === BATCH_METHODS.EXECUTE)
          received.push(request.params.input.messages[0]!.content);
        return { value: f.value, bill: f.bill };
      },
    },
    {
      buyerNodeId: f.request.params.quote.offer.buyerNodeId,
      sellerNodeId: f.request.params.quote.offer.nodeId,
    },
  );
  t.after(wire.close);
  const client = createBatchChannelClient(
    wire.endpoint,
    wire.destination,
    wire.destination.id().toString(),
    { now: () => f.request.params.quote.offer.issuedAt },
  );
  t.after(async () => {
    await client.close();
    await client.settled();
  });
  return client;
}

void test('a paid request carries 1 MiB of conversation and no more', async () => {
  const f = await fixture();
  assert.equal(BATCH_CHANNEL.inputBytes, MIB);
  assert.equal(FREE_EXECUTION.inputBytes, STANDARD);
  const request = parseBatchChannelRequest(asking(f, code(MIB)));
  assert.equal(request.method, BATCH_METHODS.EXECUTE);
  assert.throws(() => parseBatchChannelRequest(asking(f, code(MIB + 1))), {
    code: PAID_EXECUTION_CODES.LIMIT,
  });
});

void test('only a conversation an older seller cannot read counts as long', async () => {
  const f = await fixture();
  const long = (content: string) =>
    requiresLongInput(asking(f, content).params.input);
  assert.equal(long(code(STANDARD)), false);
  assert.equal(long(code(STANDARD + 1)), true);
  assert.equal(long('\u0001'.repeat(STANDARD)), true);
});

void test('a 1 MiB conversation crosses the seller and buyer transport', async (t) => {
  const f = await fixture();
  const received: string[] = [];
  const client = await wired(t, f, received);
  const content = code(MIB);
  await assert.rejects(client.exchange(asking(f, content)), {
    code: SESSION_CODES.BINDING,
  });
  assert.equal(received.length, 1);
  assert.equal(received[0], content);
});

const PIECE = 65_536;
const PIECE_MS = 40;

function arriving(bytes: Uint8Array, waitMs: (piece: number) => number) {
  let offset = 0;
  let pieces = 0;
  return {
    send: {
      writeAll: async () => {},
      finish: async () => {},
    },
    recv: {
      async readExact(size: number) {
        assert.ok(size <= PIECE);
        if (offset >= 4) await sleep(waitMs(pieces++));
        offset += size;
        return [...bytes.subarray(offset - size, offset)];
      },
      read: async () => [],
    },
  } as unknown as ControlStream;
}
async function received(
  f: Fixture,
  waitMs: (piece: number) => number,
  limits: BatchStreamLimits = {},
  channelOpen = true,
) {
  const seen: BatchChannelRequest[] = [];
  const bytes = encodeControlFrame(
    asking(f, code(MIB)),
    BATCH_CHANNEL.requestBytes,
  );
  await serveBatchChannelStream(
    arriving(bytes, waitMs),
    routedBatchService(
      {
        channelOpen: (peer) =>
          channelOpen && peer === f.request.params.quote.offer.buyerNodeId,
        exchange: async (request) => {
          seen.push(request);
          return { value: f.value, bill: f.bill };
        },
      },
      () => EXECUTION_ROUTES.RELAY,
    ),
    f.request.params.quote.offer.buyerNodeId,
    () => {},
    new AbortController().signal,
    () => () => {},
    () => true,
    { ingressMs: PIECE_MS * 6, ...limits },
  );
  return { seen };
}

void test('a long request may take longer than one receive limit while its pieces keep arriving', async () => {
  const { seen } = await received(await fixture(), () => PIECE_MS);
  assert.equal(seen.length, 1);
});

void test('only a buyer with an open channel gets more time for a long request', async () => {
  const f = await fixture();
  const steady = await received(f, () => PIECE_MS, {}, false);
  assert.equal(steady.seen.length, 0);
  const quick = await received(f, () => 0, { ingressMs: 5000 }, false);
  assert.equal(quick.seen.length, 1);
});

void test('a long request that stops arriving is dropped after one receive limit', async () => {
  const { seen } = await received(await fixture(), (piece) =>
    piece === 1 ? PIECE_MS * 20 : 0,
  );
  assert.equal(seen.length, 0);
});

void test('a long request has to keep a minimum rate, within a total time', async () => {
  const slow = () => PIECE_MS * 2;
  const fixed = await fixture();
  const rate = await received(fixed, slow, { ingressBytesPerMs: PIECE });
  assert.equal(rate.seen.length, 0);
  const total = await received(fixed, slow, { ingressTotalMs: PIECE_MS * 20 });
  assert.equal(total.seen.length, 0);
  const steady = await received(fixed, slow);
  assert.equal(steady.seen.length, 1);
});

void test('a 2 MiB request may arrive at a slow home upload and not much slower', () => {
  const pieces = 32;
  const finished = (bytesPerMs: number) => {
    let received = 0;
    let now = 0;
    const left = ingressTime(
      {},
      () => received,
      () => now,
    );
    for (let piece = 0; piece < pieces; piece++) {
      if (PIECE / bytesPerMs > left()) return false;
      now += PIECE / bytesPerMs;
      received += PIECE;
    }
    return now <= 40_000;
  };
  assert.equal(finished(250), true);
  assert.equal(finished(62), true);
  assert.equal(finished(45), false);
});
