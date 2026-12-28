import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { BATCH_METHODS, batchFail } from '@gyblos/protocol/batch-channel';
import {
  OPENING_STATUS,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { multisellerLoopback } from './support/multiseller-session';

const ANSWER_MS = 20_000;
const CASE_MS = 60_000;

async function heldOpening(
  t: TestContext,
  {
    shown = true,
    busy = false,
    refusals = 0,
  }: { shown?: boolean; busy?: boolean; refusals?: number },
) {
  const release = batchDeferred<void>();
  t.after(() => release.resolve());
  const fixture = await multisellerLoopback(null, '10000');
  t.after(fixture.close);
  const [first] = fixture.offers;
  const [service] = fixture.services;
  assert.ok(first && service);
  const exchange = service.exchange.bind(service);
  let openings = 0;
  let opening = false;
  let refused = 0;
  Object.assign(service, {
    exchange: async (...args: Parameters<typeof exchange>) => {
      if (busy && opening) return batchFail(SESSION_CODES.BUSY);
      if (args[0].method === BATCH_METHODS.OPEN && refused < refusals) {
        refused++;
        return batchFail(SESSION_CODES.BUSY);
      }
      const reply = await exchange(...args);
      if (args[0].method !== BATCH_METHODS.OPEN || openings++) return reply;
      opening = true;
      await release.promise;
      opening = false;
      return reply;
    },
  });
  Object.assign(fixture.a.buyerOptions, {
    openingStatus: async () =>
      shown && fixture.a.calls.includes('deposit')
        ? OPENING_STATUS.PRESENT
        : OPENING_STATUS.UNKNOWN,
  });
  const stop = new AbortController();
  const { endpoint } = fixture.options;
  const pending = async () => {
    const [row] = await inspectBatchPool(fixture.paths);
    return row?.stored?.openingPending === true;
  };
  const buyer = createBuyerSessionPool({
    ...fixture.options,
    endpoint: {
      ...endpoint,
      connect: async (...args) => {
        const connection = await endpoint.connect(...args);
        const openBi = connection.openBi.bind(connection);
        return Object.assign(connection, {
          openBi: async () => {
            if (stop.signal.aborted || !(await pending())) return openBi();
            stop.abort();
            throw new Error('synthetic connection ended');
          },
        });
      },
    },
  });
  t.after(buyer.close);
  const ask = async (sequence: number, signal: AbortSignal) =>
    buyer.execute(await first.quote(sequence), first.input, signal);
  await assert.rejects(ask(1, stop.signal));
  assert.equal(openings, 0);
  assert.equal(await pending(), true);
  return {
    ask: (sequence: number) => ask(sequence, AbortSignal.timeout(ANSWER_MS)),
    openings: () => openings,
    refused: () => refused,
    release: () => release.resolve(),
    deposits: () => fixture.a.calls.filter((call) => call === 'deposit').length,
  };
}

void test(
  'a question goes on once the chain shows the deposit, although the seller never confirms it',
  { timeout: CASE_MS },
  async (t) => {
    const held = await heldOpening(t, {});
    await held.ask(2);
    assert.equal(held.deposits(), 1);
  },
);

void test(
  'a question lets a seller that is still opening the channel finish',
  { timeout: CASE_MS },
  async (t) => {
    const held = await heldOpening(t, { busy: true });
    const answered = held.ask(2);
    const opened = setTimeout(held.release, 2_000);
    t.after(() => clearTimeout(opened));
    await answered;
    assert.equal(held.deposits(), 1);
  },
);

void test(
  'a stopped deposit is handed over again while the seller opens for other buyers',
  { timeout: CASE_MS },
  async (t) => {
    const held = await heldOpening(t, { refusals: 3 });
    held.release();
    await held.ask(2);
    assert.equal(held.refused(), 3);
    assert.equal(held.deposits(), 1);
  },
);

void test(
  'a deposit that the chain never shows is waited for once, and handed over once',
  { timeout: CASE_MS },
  async (t) => {
    const held = await heldOpening(t, { shown: false });
    const { maxOpeningConfirmMs } = BATCH_SESSION_DEFAULTS;
    t.after(() =>
      Object.assign(BATCH_SESSION_DEFAULTS, { maxOpeningConfirmMs }),
    );
    Object.assign(BATCH_SESSION_DEFAULTS, { maxOpeningConfirmMs: 1_000 });
    for (const sequence of [2, 3, 4])
      await assert.rejects(held.ask(sequence), {
        code: SESSION_CODES.OPENING_PENDING,
      });
    assert.equal(held.openings(), 1);
  },
);
