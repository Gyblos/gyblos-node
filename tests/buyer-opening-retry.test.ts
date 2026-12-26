// A failed OPEN can be recovered without re-signing the deposit or replaying inference.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type { OpeningProgress } from '@gyblos/node/batch-buyer';
import { OPENING_PROGRESS_PHASES } from '@gyblos/node/constants';
import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import {
  OPENING_STATUS,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';

import { batchPrepareFixture } from './support/batch-prepare';
import { FEE_PAYER_REFUSAL } from './support/cli-e2e-refusals';

for (const status of Object.values(OPENING_STATUS)) {
  void test(`uncertain OPEN checks the original deposit: ${status}`, async (t) => {
    let observations = 0;
    const confirmation = new AbortController();
    if (status === OPENING_STATUS.UNKNOWN) {
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      t.mock.method(AbortSignal, 'timeout', (ms: number) =>
        ms === BATCH_SESSION_DEFAULTS.maxOpeningConfirmMs
          ? confirmation.signal
          : timeout(ms),
      );
    }
    const f = await batchPrepareFixture(async () => {
      observations++;
      if (observations === 2) confirmation.abort();
      return status;
    });
    t.after(f.close);
    const payloads: string[] = [];
    f.intercept(async (...args) => {
      const [request] = args;
      if (request.method === BATCH_METHODS.OPEN) {
        payloads.push(request.params.payload);
        if (payloads.length === 1) {
          if (status === OPENING_STATUS.PRESENT)
            await f.service.exchange(...args);
          throw new BatchChannelError(SESSION_CODES.UNAVAILABLE);
        }
      }
      return f.service.exchange(...args);
    });
    const run = f.buyer.execute(await f.offers.quote(1), f.offers.input);
    if (status === OPENING_STATUS.PRESENT) {
      assert.equal((await run).text, 'ok!');
      assert.deepEqual(payloads, [payloads[0], payloads[0]]);
      assert.equal(f.offers.generations(), 1);
      assert.deepEqual(f.rig.calls, ['deposit']);
    } else {
      await assert.rejects(run, {
        code:
          status === OPENING_STATUS.ABSENT
            ? SESSION_CODES.OPENING_ABSENT
            : status === OPENING_STATUS.FEE_PAYER_RENT
              ? SESSION_CODES.FEE_PAYER_RENT
              : SESSION_CODES.OPENING_PENDING,
      });
      assert.equal(payloads.length, 1);
      assert.equal(f.offers.generations(), 0);
    }
    assert.ok(observations >= (status === OPENING_STATUS.UNKNOWN ? 2 : 1));
    assert.equal(f.refusedOpenings(), 0);
  });
}

void test('permission withdrawn before OPEN does not claim or observe a deposit', async (t) => {
  let observations = 0;
  const denied = new BatchChannelError(SESSION_CODES.UNVERIFIED);
  const fixture = await batchPrepareFixture(
    async () => {
      observations++;
      return OPENING_STATUS.ABSENT;
    },
    async () => {
      throw denied;
    },
  );
  t.after(fixture.close);
  await assert.rejects(
    fixture.buyer.execute(await fixture.offers.quote(1), fixture.offers.input),
    (error: unknown) => error === denied,
  );
  assert.equal(fixture.rig.buyer.snapshot().channelId, '');
  assert.equal(fixture.pendingOpening(), false);
  assert.equal(observations, 0);
  assert.deepEqual(fixture.rig.calls, []);
});

void test('permission withdrawn after the deposit prevents replay and inference', async (t) => {
  let allowed = true;
  let permits = 0;
  const fixture = await batchPrepareFixture(
    async () => {
      allowed = false;
      return OPENING_STATUS.PRESENT;
    },
    async (work) => {
      permits++;
      if (!allowed) throw new BatchChannelError(SESSION_CODES.UNVERIFIED);
      return work();
    },
  );
  t.after(fixture.close);
  let opens = 0;
  fixture.intercept(async (...args) => {
    const result = await fixture.service.exchange(...args);
    if (args[0].method === BATCH_METHODS.OPEN && ++opens === 1)
      throw new BatchChannelError(SESSION_CODES.UNAVAILABLE);
    return result;
  });
  await assert.rejects(
    fixture.buyer.execute(await fixture.offers.quote(1), fixture.offers.input),
    { code: SESSION_CODES.OPENING_PENDING },
  );
  assert.equal(permits, 2);
  assert.equal(opens, 1);
  assert.equal(fixture.pendingOpening(), true);
  assert.notEqual(fixture.rig.buyer.snapshot().channelId, '');
  assert.equal(fixture.offers.generations(), 0);
  assert.deepEqual(fixture.rig.calls, ['deposit']);
});

for (const presigned of [false, true])
  void test(`an acknowledged opening waits for the original deposit when already signed: ${presigned}`, async (t) => {
    let reads = 0;
    let visible = false;
    const f = await batchPrepareFixture(async () => {
      visible = ++reads > 1;
      return visible ? OPENING_STATUS.PRESENT : OPENING_STATUS.UNKNOWN;
    });
    t.after(f.close);
    if (presigned) await f.rig.buyer.open();
    let opens = 0;
    let executions = 0;
    f.intercept(async (...args) => {
      if (args[0].method === BATCH_METHODS.OPEN) opens++;
      if (args[0].method === BATCH_METHODS.EXECUTE) {
        executions++;
        if (!visible) throw new BatchChannelError(SESSION_CODES.UNVERIFIED);
      }
      return f.service.exchange(...args);
    });
    const result = await f.buyer.execute(
      await f.offers.quote(1),
      f.offers.input,
    );
    assert.equal(result.text, 'ok!');
    assert.equal(opens, 1);
    assert.equal(executions, 1);
    assert.equal(f.offers.generations(), 1);
    assert.deepEqual(f.rig.calls, ['deposit']);
  });

void test('an acknowledged opening reports progress while the deposit is not yet visible', async (t) => {
  let reads = 0;
  const events: OpeningProgress[] = [];
  const f = await batchPrepareFixture(
    async () => (++reads > 1 ? OPENING_STATUS.PRESENT : OPENING_STATUS.UNKNOWN),
    undefined,
    undefined,
    (progress) => events.push(progress),
  );
  t.after(f.close);
  const result = await f.buyer.execute(await f.offers.quote(1), f.offers.input);
  assert.equal(result.text, 'ok!');
  assert.equal(f.offers.generations(), 1);
  const [event] = events;
  assert.equal(events.length, 1);
  assert.equal(event?.phase, OPENING_PROGRESS_PHASES.OPENING);
  assert.ok((event?.elapsedMs ?? -1) >= 0);
});

void test(
  'an acknowledged opening keeps waiting for the deposit past the old 30 second window',
  { timeout: 60_000 },
  async (t) => {
    let started = 0;
    const f = await batchPrepareFixture(async () =>
      Date.now() - started > 31_000
        ? OPENING_STATUS.PRESENT
        : OPENING_STATUS.UNKNOWN,
    );
    t.after(f.close);
    started = Date.now();
    const result = await f.buyer.execute(
      await f.offers.quote(1),
      f.offers.input,
    );
    assert.equal(result.text, 'ok!');
    assert.equal(f.offers.generations(), 1);
  },
);

void test('a delayed OPEN reports progress before the deposit is seen', async (t) => {
  const events: OpeningProgress[] = [];
  const f = await batchPrepareFixture(
    async () => OPENING_STATUS.PRESENT,
    undefined,
    undefined,
    (progress) => events.push(progress),
  );
  t.after(f.close);
  let reportedBeforeReply = 0;
  f.intercept(async (...args) => {
    if (args[0].method === BATCH_METHODS.OPEN) {
      await delay(150);
      reportedBeforeReply = events.length;
    }
    return f.service.exchange(...args);
  });
  const result = await f.buyer.execute(await f.offers.quote(1), f.offers.input);
  assert.equal(result.text, 'ok!');
  assert.ok(
    reportedBeforeReply >= 1,
    'no progress was reported while OPEN waited',
  );
  assert.equal(events[0]?.phase, OPENING_PROGRESS_PHASES.OPENING);
});

void test('a throwing progress sink does not change the opening', async (t) => {
  let calls = 0;
  let opens = 0;
  const f = await batchPrepareFixture(
    async () => (opens > 0 ? OPENING_STATUS.PRESENT : OPENING_STATUS.ABSENT),
    undefined,
    undefined,
    () => {
      calls++;
      throw new Error('sink failure');
    },
  );
  t.after(f.close);
  f.intercept(async (...args) => {
    if (args[0].method === BATCH_METHODS.OPEN) opens++;
    return f.service.exchange(...args);
  });
  const result = await f.buyer.execute(await f.offers.quote(1), f.offers.input);
  assert.equal(result.text, 'ok!');
  assert.ok(calls >= 1, 'the sink was never called');
  assert.equal(opens, 1, 'the sink failure changed the OPEN requests');
});

void test('a seller acknowledgement alone cannot authorize inference for an absent deposit', async (t) => {
  const f = await batchPrepareFixture(async () => OPENING_STATUS.ABSENT);
  t.after(f.close);
  await assert.rejects(
    f.buyer.execute(await f.offers.quote(1), f.offers.input),
    { code: SESSION_CODES.OPENING_ABSENT },
  );
  assert.equal(f.offers.generations(), 0);
  assert.deepEqual(f.rig.calls, ['deposit']);
});

void test('a remote refusal for the fee payer is final: the opening is neither replayed nor polled on chain', async (t) => {
  let polled = 0;
  const f = await batchPrepareFixture(async () => {
    polled++;
    return OPENING_STATUS.ABSENT;
  });
  t.after(f.close);
  let opens = 0;
  f.intercept(async (...args) => {
    const [request] = args;
    if (request.method === BATCH_METHODS.OPEN) {
      opens++;
      throw new BatchChannelError(SESSION_CODES.FEE_PAYER_RENT, true);
    }
    return f.service.exchange(...args);
  });
  const refusal: unknown = await f.buyer
    .execute(await f.offers.quote(1), f.offers.input)
    .catch((error: unknown) => error);
  const view = classifyPaidError(refusal);
  assert.equal(view?.code, SESSION_CODES.FEE_PAYER_RENT);
  assert.equal(view.neverSent, true);
  assert.equal(view.detail, FEE_PAYER_REFUSAL);
  assert.equal(opens, 1);
  assert.equal(polled, 0);
  assert.equal(f.refusedOpenings(), 1);
  assert.equal(f.offers.generations(), 0);
});

void test('after a remote fee payer refusal, the next question checks the deposit on chain before the buyer pays that seller', async (t) => {
  const steps: string[] = [];
  const f = await batchPrepareFixture(async () => {
    steps.push('chain');
    return OPENING_STATUS.ABSENT;
  });
  t.after(f.close);
  let refuse = true;
  f.intercept(async (...args) => {
    const [request] = args;
    if (request.method === BATCH_METHODS.OPEN) {
      steps.push('open');
      if (refuse)
        throw new BatchChannelError(SESSION_CODES.FEE_PAYER_RENT, true);
    }
    return f.service.exchange(...args);
  });
  await assert.rejects(
    f.buyer.execute(await f.offers.quote(1), f.offers.input),
    { code: SESSION_CODES.FEE_PAYER_RENT },
  );
  assert.deepEqual(steps, ['open']);
  refuse = false;
  await assert.rejects(
    f.buyer.execute(await f.offers.quote(2), f.offers.input),
    { code: SESSION_CODES.OPENING_ABSENT },
  );
  assert.deepEqual(steps, ['open', 'chain']);
  assert.equal(f.offers.generations(), 0);
});

void test('a deposit that is still unseen after three checks is awaited, not reported pending', async (t) => {
  let observations = 0;
  const f = await batchPrepareFixture(async () => {
    observations++;
    return observations <= 3 ? OPENING_STATUS.UNKNOWN : OPENING_STATUS.PRESENT;
  });
  t.after(f.close);
  const payloads: string[] = [];
  f.intercept(async (...args) => {
    const [request] = args;
    if (request.method === BATCH_METHODS.OPEN) {
      payloads.push(request.params.payload);
      if (payloads.length === 1)
        throw new BatchChannelError(SESSION_CODES.UNAVAILABLE);
    }
    return f.service.exchange(...args);
  });
  assert.equal(
    (await f.buyer.execute(await f.offers.quote(1), f.offers.input)).text,
    'ok!',
  );
  assert.equal(observations, 4);
  assert.equal(f.offers.generations(), 1);
  assert.deepEqual(f.rig.calls, ['deposit']);
});

for (const status of [OPENING_STATUS.PRESENT, OPENING_STATUS.ABSENT]) {
  void test(`a closed refusal of an unproven opening still checks the deposit: ${status}`, async (t) => {
    const f = await batchPrepareFixture(async () => status);
    t.after(f.close);
    let opens = 0;
    f.intercept(async (...args) => {
      const [request] = args;
      if (request.method === BATCH_METHODS.OPEN && ++opens === 1) {
        if (status === OPENING_STATUS.PRESENT)
          await f.service.exchange(...args);
        throw new BatchChannelError(SESSION_CODES.CLOSED);
      }
      return f.service.exchange(...args);
    });
    const run = f.buyer.execute(await f.offers.quote(1), f.offers.input);
    if (status === OPENING_STATUS.PRESENT) {
      assert.equal((await run).text, 'ok!');
      assert.equal(opens, 2);
      assert.equal(f.offers.generations(), 1);
      assert.deepEqual(f.rig.calls, ['deposit']);
    } else {
      await assert.rejects(run, { code: SESSION_CODES.OPENING_ABSENT });
      assert.equal(opens, 1);
      assert.equal(f.offers.generations(), 0);
    }
  });
}
