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

import { batchPrepareFixture } from './support/batch-prepare';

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
