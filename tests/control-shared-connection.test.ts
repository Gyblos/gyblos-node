import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import type { Connection, Endpoint } from '@number0/iroh';

import { CONTROL_CAPACITY } from '@gyblos/core/constants';
import { CONTROL_CODES, CONTROL_LIMITS } from '@gyblos/protocol/constants';
import {
  ControlFrameReader,
  encodeControlFrame,
} from '@gyblos/protocol/control-framing';
import type { PeerAddress } from '@gyblos/protocol/peer';
import { createControlTransport } from '@gyblos/transport-iroh/control-client';

const SELLER = '2'.repeat(64);
const QUERY_MS = 2000;

function oneConnectionSeller(
  answerMs: (value: unknown) => number = () => 5,
  dialMs: (dial: number) => number = () => 1,
) {
  const seen = { dials: 0, open: 0, streams: 0, most: 0, asked: 0 };
  const connect = async () => {
    seen.dials++;
    await delay(dialMs(seen.dials));
    if (seen.open) throw new Error('Synthetic refusal of a second connection');
    seen.open++;
    const closed = new AbortController();
    const close = () => {
      if (closed.signal.aborted) return;
      closed.abort();
      seen.open--;
    };
    return {
      close,
      closeReason: () => (closed.signal.aborted ? 'closed' : null),
      remoteId: () => ({ toString: () => SELLER }),
      openBi: async () => {
        seen.most = Math.max(seen.most, ++seen.streams);
        let answer: Uint8Array = new Uint8Array();
        let at = 0;
        const read = (length: number) =>
          [...answer.slice(at, (at += length))] as number[];
        return {
          send: {
            writeAll: async (bytes: number[]) => {
              const reader = new ControlFrameReader(
                CONTROL_LIMITS.requestBytes,
              );
              reader.push(Uint8Array.from(bytes));
              const value = reader.finish();
              seen.asked++;
              answer = encodeControlFrame(value, CONTROL_LIMITS.responseBytes);
              await delay(answerMs(value), undefined, {
                signal: closed.signal,
              }).finally(() => seen.streams--);
            },
            finish: async () => {},
          },
          recv: {
            readExact: async (length: number) => read(length),
            read: async () => [],
          },
        };
      },
    } as unknown as Connection;
  };
  const endpoint = {
    id: () => ({ toString: () => '1'.repeat(64) }),
    connect,
  } as unknown as Endpoint;
  const question = (
    queryMs = QUERY_MS,
    route?: Pick<PeerAddress, 'httpsOrigin' | 'irohAvailable'>,
  ) =>
    createControlTransport(
      endpoint,
      {
        id: () => SELLER,
        relayUrl: () => null,
        directAddresses: () => [],
        ...route,
      },
      SELLER,
      { queryMs },
    );
  return { seen, question };
}

void test('a control link shares pacing but retires connections when the signed routes change', async () => {
  const { seen, question } = oneConnectionSeller();
  const httpsOrigin = 'https://seller.example.com';
  const requests = [
    question(),
    question(QUERY_MS, { httpsOrigin }),
    question(QUERY_MS, { httpsOrigin }),
    question(QUERY_MS, { httpsOrigin, irohAvailable: true }),
    question(QUERY_MS, {
      httpsOrigin: 'https://next.example.com',
      irohAvailable: true,
    }),
    question(),
  ];
  try {
    for (const [index, request] of requests.entries()) {
      assert.deepEqual(await request.exchange({ index }), { index });
      assert.equal(seen.open, 1);
    }
    assert.equal(seen.dials, 5);
    assert.equal(seen.asked, 6);
  } finally {
    await Promise.all(requests.map((request) => request.close()));
  }
  assert.equal(seen.open, 0);
});

void test('two questions at once to one seller share its only connection', async () => {
  const { seen, question } = oneConnectionSeller();
  const questions = [question(), question()];
  const answers = await Promise.all(
    questions.map((one, index) => one.exchange({ index })),
  );
  assert.deepEqual(answers, [{ index: 0 }, { index: 1 }]);
  assert.deepEqual([seen.dials, seen.open, seen.most], [1, 1, 1]);
  await questions[0]!.close();
  assert.equal(seen.open, 1);
  assert.deepEqual(await questions[1]!.exchange({ again: 1 }), { again: 1 });
  assert.equal(seen.dials, 1);
  await questions[1]!.close();
  assert.equal(seen.open, 0);
});

void test('cancelling one question leaves the answer of the other one alone', async () => {
  const { seen, question } = oneConnectionSeller(() => 40);
  const first = question();
  const second = question();
  const controller = new AbortController();
  const cancelled = first.exchange({ first: true }, controller.signal);
  const kept = second.exchange({ second: true });
  await delay(20);
  controller.abort();
  await assert.rejects(cancelled, { code: CONTROL_CODES.CANCELLED });
  await first.close();
  await first.settled();
  assert.deepEqual(await kept, { second: true });
  assert.deepEqual([seen.dials, seen.most], [1, 1]);
  await second.close();
  assert.equal(seen.open, 0);
});

void test('a question cancelled while it waits for its turn sends nothing', async () => {
  const { seen, question } = oneConnectionSeller(() => 40);
  const first = question();
  const second = question();
  const kept = first.exchange({ first: true });
  const controller = new AbortController();
  const cancelled = second.exchange({ second: true }, controller.signal);
  controller.abort();
  await assert.rejects(cancelled, { code: CONTROL_CODES.CANCELLED });
  await second.close();
  assert.deepEqual(await kept, { first: true });
  assert.equal(seen.asked, 1);
  await first.close();
});

void test('a request the seller never answers ends its connection and the next question opens another', async () => {
  const { seen, question } = oneConnectionSeller((value) =>
    JSON.stringify(value).includes('stuck') ? 60_000 : 1,
  );
  const first = question(60);
  const second = question(QUERY_MS);
  const stuck = first.exchange({ stuck: true });
  const kept = second.exchange({ second: true });
  await assert.rejects(stuck, { code: CONTROL_CODES.CANCELLED });
  assert.deepEqual(await kept, { second: true });
  assert.deepEqual([seen.dials, seen.open], [2, 1]);
  await Promise.all([first.close(), second.close()]);
  assert.equal(seen.open, 0);
});

void test('questions waiting behind an unanswered request fail with it, and a later one dials again', async () => {
  let silent = true;
  const { seen, question } = oneConnectionSeller(() => (silent ? 60_000 : 1));
  const [stuck, waiting, later] = [question(60), question(60), question(60)];
  const both = await Promise.allSettled([
    stuck.exchange({ stuck: true }),
    waiting.exchange({ waiting: true }),
  ]);
  assert.deepEqual(
    both.map(({ status }) => status),
    ['rejected', 'rejected'],
  );
  assert.equal(seen.asked, 1);
  silent = false;
  assert.deepEqual(await later.exchange({ later: true }), { later: true });
  assert.deepEqual([seen.dials, seen.asked], [2, 2]);
  await Promise.all([stuck, waiting, later].map((one) => one.close()));
  assert.equal(seen.open, 0);
});

void test('the last question to leave waits for the request it cut short', async () => {
  const { seen, question } = oneConnectionSeller(() => 60_000);
  const first = question();
  const second = question();
  const controller = new AbortController();
  const cancelled = first.exchange({ first: true }, controller.signal);
  const waiting = second.exchange({ second: true });
  await delay(20);
  controller.abort();
  await assert.rejects(cancelled, { code: CONTROL_CODES.CANCELLED });
  await first.close();
  assert.equal(seen.streams, 1);
  await second.close();
  await assert.rejects(waiting, { code: CONTROL_CODES.CANCELLED });
  await second.settled();
  assert.deepEqual([seen.streams, seen.open], [0, 0]);
});

void test('a connection attempt that hangs does not hold the next question, and closes when it completes', async () => {
  const { seen, question } = oneConnectionSeller(
    () => 1,
    (dial) => (dial === 1 ? 2000 : 1),
  );
  const stuck = question(40);
  const next = question();
  await assert.rejects(stuck.exchange({ stuck: true }), {
    code: CONTROL_CODES.CANCELLED,
  });
  await stuck.close();
  const started = performance.now();
  assert.deepEqual(await next.exchange({ next: true }), { next: true });
  await next.close();
  await next.settled();
  assert.ok(performance.now() - started < 1000);
  assert.deepEqual([seen.dials, seen.open], [2, 0]);
  await stuck.settled();
  assert.deepEqual([seen.asked, seen.open], [1, 0]);
});

void test('a client that never asked anything does not keep the connection open', async () => {
  const { seen, question } = oneConnectionSeller();
  const idle = question();
  const asked = question();
  assert.deepEqual(await asked.exchange({ one: 1 }), { one: 1 });
  await asked.close();
  assert.equal(seen.open, 0);
  await idle.close();
});

void test('many questions at once stay inside the request rate a seller accepts', async (t) => {
  const { seen, question } = oneConnectionSeller(() => 0);
  const questions = Array.from({ length: 4 }, () => question(10_000));
  t.after(() => Promise.all(questions.map((one) => one.close())));
  const started = performance.now();
  await Promise.all(
    questions.map(async (one) => {
      for (let query = 0; query < 4; query++) await one.exchange({ query });
    }),
  );
  const elapsed = performance.now() - started;
  const refilled =
    ((16 - CONTROL_CAPACITY.peerBurst) / CONTROL_CAPACITY.peerRate) * 1000;
  assert.equal(seen.asked, 16);
  assert.ok(elapsed >= refilled, `${elapsed} ms`);
});
