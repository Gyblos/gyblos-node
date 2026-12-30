import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { test } from 'node:test';

import { CONTROL_LIMITS, ENGINE_ERROR_CODES } from '@gyblos/protocol/constants';
import { EngineError } from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { batchOfferFixture } from '../support/batch-iroh-offer';
import { sessionRig } from '../support/batch-session';
import {
  failureCode,
  issueBurst,
  launchTimings,
  summarize,
} from './channel-benchmark-stats';

void test('C03 quote timestamps stay consistent across an advancing millisecond', async (t) => {
  const f = await sessionRig();
  t.after(async () => {
    await f.dispose();
    await rm(f.root, { recursive: true, force: true });
  });
  let time = f.now();
  const offers = await batchOfferFixture(f.terms, f.owner, () => ++time);
  const first = await offers.quote(1);
  const second = await offers.quote(2);
  for (const offer of [offers.base, first.offer, second.offer]) {
    assert.equal(
      offer.expiresAt - offer.issuedAt,
      CONTROL_LIMITS.quoteLifetimeMs,
    );
    assert.ok(offer.availability.observedAt <= offer.issuedAt);
  }
  assert.ok(second.offer.issuedAt > first.offer.issuedAt);
});

void test('C03 elapsed times use nearest rank and throughput uses one wall clock per burst', () => {
  const row = (first: number, end: number) => ({ first, end, tokens: 96 });
  const report = summarize(
    [
      [row(5, 100), row(25, 80)],
      [row(12, 40), row(7, 60)],
    ],
    2,
    96,
  );
  assert.deepEqual(report, {
    count: 4,
    ttftMs: [7, 25],
    totalMs: [60, 100],
    tokensPerSecond: 2400,
  });
});

void test('C03 unequal token counts, lost requests or invalid timing cannot produce a comparison', () => {
  const row = { first: 2, end: 20, tokens: 96 };
  for (const invalid of [
    [],
    [[row]],
    [[row, { ...row, tokens: 95 }]],
    [[row, { ...row, first: 21 }]],
    [[row, { ...row, first: Number.NaN }]],
    [[row, { ...row, end: Number.POSITIVE_INFINITY }]],
  ])
    assert.throws(() => summarize(invalid, 2, 96));
});

void test('C03 offered requests enter in order with bounded concurrency and a failure stops new dispatch', async () => {
  const started: number[] = [];
  let active = 0;
  let peak = 0;
  const result = await issueBurst(8, 2, async (i) => {
    started.push(i);
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    if (i === 2) throw new Error('synthetic');
    return i;
  });
  assert.equal(peak, 2);
  assert.deepEqual(started, [0, 1, 2, 3]);
  assert.equal(result.filter((v) => v.status === 'rejected').length, 1);
  assert.equal(result.length, 4);
});

void test('C03 launch timings count accepted and failed operations without retaining payloads or exceptions', async () => {
  let now = 100;
  const timing = launchTimings(() => now);
  now += 12;
  const first = timing.buyerHold(async () => {
    now += 3;
    return 'private-value';
  });
  assert.equal(await first, 'private-value');
  const error = new Error('private-error');
  await assert.rejects(
    timing.buyerHold(async () => {
      now += 5;
      throw error;
    }),
    (value) => value === error,
  );
  assert.deepEqual(timing.report().buyerHold, {
    started: 2,
    completed: 1,
    failed: 1,
    firstStartMs: 12,
    lastStartMs: 15,
    lastSuccessMs: 15,
    lastEndMs: 20,
  });
  assert.doesNotMatch(JSON.stringify(timing.report()), /private/);
});

void test('C03 direct failures preserve only engine codes and cannot masquerade as a channel failure', () => {
  const error = new EngineError(ENGINE_ERROR_CODES.TIMEOUT);
  assert.equal(failureCode(error, false), ENGINE_ERROR_CODES.TIMEOUT);
  assert.equal(failureCode(error, true), PAID_EXECUTION_CODES.INTERNAL);
  const secret = 'PRIVATE-CANARY';
  assert.equal(failureCode(new Error(secret), false), undefined);
  assert.equal(
    failureCode(Object.assign(error, { code: secret }), false),
    undefined,
  );
});
