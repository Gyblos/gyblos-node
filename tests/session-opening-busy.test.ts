import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import {
  OPENING_STATUS,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';

import { blockProduct } from './support/batch-block-product';
import { batchPrepareFixture } from './support/batch-prepare';

const BUSY_MS = 4_000;
const MOST_SENDS = 5;

void test('a deposit that reaches a seller busy with another buyer is handed over again and opens the channel once', async (t) => {
  let landed = false;
  const f = await batchPrepareFixture(async () =>
    landed ? OPENING_STATUS.PRESENT : OPENING_STATUS.UNKNOWN,
  );
  t.after(f.close);
  const payloads: string[] = [];
  f.intercept(async (...args) => {
    const [request] = args;
    if (request.method === BATCH_METHODS.OPEN) {
      payloads.push(request.params.payload);
      if (payloads.length === 1)
        throw new BatchChannelError(SESSION_CODES.BUSY);
      landed = true;
    }
    return f.service.exchange(...args);
  });
  const answer = await f.buyer.execute(
    await f.offers.quote(1),
    f.offers.input,
    AbortSignal.timeout(5_000),
  );
  assert.equal(answer.text, 'ok!');
  assert.deepEqual(payloads, [payloads[0], payloads[0]]);
  assert.deepEqual(f.rig.calls, ['deposit']);
});

void test('a deposit is handed over less often the longer the seller stays busy', async (t) => {
  let landed = false;
  const f = await batchPrepareFixture(async () =>
    landed ? OPENING_STATUS.PRESENT : OPENING_STATUS.UNKNOWN,
  );
  t.after(f.close);
  let handed = 0;
  let first: number | undefined;
  f.intercept(async (...args) => {
    if (args[0].method === BATCH_METHODS.OPEN) {
      handed++;
      first ??= performance.now();
      if (performance.now() - first < BUSY_MS)
        throw new BatchChannelError(SESSION_CODES.BUSY);
      landed = true;
    }
    return f.service.exchange(...args);
  });
  const answer = await f.buyer.execute(
    await f.offers.quote(1),
    f.offers.input,
    AbortSignal.timeout(15_000),
  );
  assert.equal(answer.text, 'ok!');
  assert.ok(handed <= MOST_SENDS, `handed over ${handed} times`);
  assert.deepEqual(f.rig.calls, ['deposit']);
});

void test('a deposit whose connection the seller closes is handed over again and opens the channel once', async (t) => {
  let landed = false;
  const f = await batchPrepareFixture(async () =>
    landed ? OPENING_STATUS.PRESENT : OPENING_STATUS.UNKNOWN,
  );
  t.after(f.close);
  const payloads: string[] = [];
  f.intercept(async (...args) => {
    const [request] = args;
    if (request.method === BATCH_METHODS.OPEN) {
      payloads.push(request.params.payload);
      if (payloads.length === 1) {
        f.dropConnection();
        throw new BatchChannelError(SESSION_CODES.UNAVAILABLE);
      }
      landed = true;
    }
    return f.service.exchange(...args);
  });
  const answer = await f.buyer.execute(
    await f.offers.quote(1),
    f.offers.input,
    AbortSignal.timeout(5_000),
  );
  assert.equal(answer.text, 'ok!');
  assert.deepEqual(payloads, [payloads[0], payloads[0]]);
  assert.deepEqual(f.rig.calls, ['deposit']);
});

void test('a deposit whose connection the seller keeps closing is not handed over after its quote ends', async (t) => {
  let ended = false;
  const f = await batchPrepareFixture(async () =>
    ended ? OPENING_STATUS.ABSENT : OPENING_STATUS.UNKNOWN,
  );
  t.after(f.close);
  const quote = await f.offers.quote(1);
  let handed = 0;
  f.intercept(async (...args) => {
    const [request] = args;
    if (request.method !== BATCH_METHODS.OPEN)
      return f.service.exchange(...args);
    if (++handed === 3) {
      f.rig.time(quote.offer.expiresAt);
      ended = true;
    }
    f.dropConnection();
    throw new BatchChannelError(SESSION_CODES.UNAVAILABLE);
  });
  await assert.rejects(
    f.buyer.execute(quote, f.offers.input, AbortSignal.timeout(8_000)),
    { code: SESSION_CODES.OPENING_ABSENT },
  );
  assert.equal(handed, 3);
  assert.deepEqual(f.rig.calls, []);
});

for (const [name, start] of Object.entries({
  question: (f, quote, signal) =>
    f.buyer.execute(quote, f.offers.input, signal),
  'channel prepared ahead': (f, quote, signal) => f.buyer.open(quote, signal),
} satisfies Record<
  string,
  (
    f: Awaited<ReturnType<typeof blockProduct>>,
    quote: Awaited<ReturnType<(typeof f)['offers']['quote']>>,
    signal: AbortSignal,
  ) => Promise<unknown>
>))
  void test(`a deposit that cannot reach the seller is not handed over after its quote ends (${name})`, async (t) => {
    const f = await blockProduct({ blocks: false });
    t.after(f.close);
    const quote = await f.offers.quote(1);
    const { connect } = f.wire.endpoint;
    let handed = 0;
    f.wire.endpoint.connect = async (...args) => {
      if (!handed) return connect(...args);
      if (++handed === 3) f.f.time(quote.offer.expiresAt);
      throw new Error('synthetic refused connection');
    };
    const { exchange } = f.service;
    f.service.exchange = async (...args) => {
      if (args[0].method !== BATCH_METHODS.OPEN) return exchange(...args);
      handed = 1;
      f.wire.reset();
      throw new BatchChannelError(SESSION_CODES.UNAVAILABLE);
    };
    const signal = AbortSignal.timeout(8_000);
    await assert.rejects(start(f, quote, signal));
    assert.equal(signal.aborted, false);
    assert.equal(handed, 3);
    assert.deepEqual(f.f.calls, []);
  });

void test('a question for a channel already open is refused as busy, not sent, while the seller serves another buyer', async (t) => {
  const f = await batchPrepareFixture(async () => OPENING_STATUS.PRESENT);
  t.after(f.close);
  const ask = async (index: number) =>
    f.buyer.execute(
      await f.offers.quote(index),
      f.offers.input,
      AbortSignal.timeout(5_000),
    );
  await ask(1);
  const methods: string[] = [];
  let busy = true;
  f.intercept(async (...args) => {
    const [{ method }] = args;
    methods.push(method);
    if (busy && method === BATCH_METHODS.OPEN)
      throw new BatchChannelError(SESSION_CODES.BUSY);
    return f.service.exchange(...args);
  });
  await assert.rejects(ask(2), { code: SESSION_CODES.BUSY });
  assert.ok(!methods.includes(BATCH_METHODS.EXECUTE));
  assert.equal(f.rig.buyer.snapshot().reservedAtomic, '0');
  busy = false;
  assert.equal((await ask(3)).text, 'ok!');
  assert.deepEqual(f.rig.calls, ['deposit']);
});
