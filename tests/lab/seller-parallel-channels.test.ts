import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  BATCH_METHODS,
  buildBatchExecutionRequest,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { parallelChannels } from '../support/seller-parallel-channels';
import { within } from '../support/test-deadline';

const chargeOf = (text: string) => (2 + text.length) * 8;
const OPENING = chargeOf('ok!');

void test('two buyers answered at the same time keep their own text, bill and channel total', async (t) => {
  const f = await parallelChannels(t);
  await f.ask(0, 1, 'open');
  await f.ask(1, 1, 'open');
  const slow = f.hold('slow');
  const quick = f.hold('quicker');
  const first = f.ask(0, 2, 'slow');
  await within(slow.entered);
  const second = f.ask(1, 2, 'quicker');
  await within(Promise.race([quick.entered, second]));
  quick.release();
  assert.equal((await within(second)).value.text, 'quicker');
  assert.equal(
    (await f.saved(1)).cumulativeAtomic,
    String(OPENING + chargeOf('quicker')),
  );
  assert.equal((await f.saved(0)).cumulativeAtomic, String(OPENING));
  slow.release();
  assert.equal((await within(first)).value.text, 'slow');
  assert.equal(
    (await f.saved(0)).cumulativeAtomic,
    String(OPENING + chargeOf('slow')),
  );
  for (const buyer of [0, 1])
    assert.equal((await f.saved(buyer)).reservedAtomic, '0');
});

void test('a slow answer does not block another buyer from reading or closing its channel', async (t) => {
  const f = await parallelChannels(t);
  await f.ask(0, 1, 'open');
  await f.ask(1, 1, 'open');
  const slow = f.hold('slow');
  const first = f.ask(0, 2, 'slow');
  first.catch(() => {});
  await within(slow.entered);
  const { channelId } = await f.saved(1);
  await assert.doesNotReject(
    f.exchange(1, { method: BATCH_METHODS.SNAPSHOT, params: { channelId } }),
  );
  const closed = await f.exchange(1, {
    method: BATCH_METHODS.CLOSE,
    params: { channelId },
  });
  assert.ok('settlement' in closed);
  assert.equal(closed.settlement.chargedAtomic, String(OPENING));
  slow.release();
  assert.equal((await within(first)).value.text, 'slow');
});

void test('shutdown waits for every answer in progress, not only the last one', async (t) => {
  const f = await parallelChannels(t);
  await f.ask(0, 1, 'open');
  await f.ask(1, 1, 'open');
  const gates = [f.hold('slow'), f.hold('quicker')];
  const answers = [f.ask(0, 2, 'slow'), f.ask(1, 2, 'quicker')];
  const settled = Promise.allSettled(answers);
  await within(
    Promise.race([
      Promise.all(gates.map((gate) => gate.entered)),
      Promise.all(answers),
    ]),
  );
  let closed = false;
  const closing = f.seller.close().then(() => {
    closed = true;
  });
  for (const gate of gates) {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(closed, false);
    gate.release();
  }
  await within(closing);
  await settled;
});

void test('a second request on a busy channel is refused without reserving or generating', async (t) => {
  const f = await parallelChannels(t);
  await f.ask(0, 1, 'open');
  const slow = f.hold('slow');
  const first = f.ask(0, 2, 'slow');
  await within(slow.entered);
  const before = await f.saved(0);
  const generations = f.offers[0]!.generations();
  await assert.rejects(
    f.exchange(0, {
      method: BATCH_METHODS.EXECUTE,
      params: buildBatchExecutionRequest(
        before.channelId,
        await f.offers[0]!.quote(3),
        f.offers[0]!.input,
      ),
    }),
    { code: SESSION_CODES.BUSY },
  );
  assert.equal(f.offers[0]!.generations(), generations);
  assert.deepEqual(await f.saved(0), before);
  slow.release();
  await within(first);
  assert.equal(
    (await f.saved(0)).cumulativeAtomic,
    String(OPENING + chargeOf('slow')),
  );
  await f.ask(0, 4, 'next');
  assert.equal(
    (await f.saved(0)).cumulativeAtomic,
    String(2 * OPENING + chargeOf('slow')),
  );
});

void test('two new buyers preparing at the same time never wait on each other', async (t) => {
  const f = await parallelChannels(t);
  const prepare = async (buyer: number, sequence: number) =>
    f.exchange(buyer, {
      method: BATCH_METHODS.PREPARE,
      params: {
        terms: f.terms(buyer),
        quote: await f.offers[buyer]!.quote(sequence),
      },
    });
  const outcomes = await within(
    Promise.allSettled([prepare(0, 1), prepare(1, 1)]),
  );
  assert.ok(outcomes.every((outcome) => outcome.status === 'fulfilled'));
  for (const buyer of [0, 1])
    assert.ok('terms' in (await within(prepare(buyer, 2))));
});

void test('two new buyers opening their channels at the same time both open and get their answer', async (t) => {
  const f = await parallelChannels(t);
  const answers = await within(
    Promise.all([f.ask(0, 1, 'open'), f.ask(1, 1, 'open')]),
  );
  assert.deepEqual(
    answers.map(({ value }) => value.text),
    ['ok!', 'ok!'],
  );
  for (const buyer of [0, 1])
    assert.equal((await f.saved(buyer)).cumulativeAtomic, String(OPENING));
});

void test('a question beyond the operations a seller runs at once is refused as busy until one of them ends', async (t) => {
  const f = await parallelChannels(t, { buyers: 3, maxOperations: 2 });
  for (const buyer of [0, 1, 2]) await f.ask(buyer, 1, 'open');
  const gates = [f.hold('slow'), f.hold('quicker')];
  const answers = [f.ask(0, 2, 'slow'), f.ask(1, 2, 'quicker')];
  await within(Promise.all(gates.map((gate) => gate.entered)));
  const before = await f.saved(2);
  const read = () =>
    f.exchange(2, {
      method: BATCH_METHODS.SNAPSHOT,
      params: { channelId: before.channelId },
    });
  const { offers } = f;
  const question = buildBatchExecutionRequest(
    before.channelId,
    await offers[2]!.quote(2),
    offers[2]!.input,
  );
  const send = () =>
    f.exchange(2, { method: BATCH_METHODS.EXECUTE, params: question });
  await assert.rejects(send(), { code: PAID_EXECUTION_CODES.BUSY });
  await assert.doesNotReject(read());
  assert.deepEqual(await f.saved(2), before);
  gates[0]!.release();
  await within(answers[0]!);
  assert.ok('bill' in (await within(send())));
  gates[1]!.release();
  await within(answers[1]!);
});
