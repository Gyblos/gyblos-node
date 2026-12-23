import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { OFFER_LIFETIME_MS } from '@gyblos/core/constants';
import { SELLER_PUBLIC_RECORDS } from '@gyblos/node/constants';
import { CONTROL_CODES, ENGINE_ERROR_CODES } from '@gyblos/protocol/constants';

import { batchDeferred } from './support/batch-deferred';
import { CHECK_LEFT_MS, heldEngineCheck } from './support/engine-check';
import { PUBLIC_TEST_NOW } from './support/public-records';
import { offerControlFixture } from './support/seller-offer-control';

const QUESTION = { prompt: 'synthetic', maxTokens: 1 };
const LONG_CHECK_MS = 50_000;
const CATALOG_MS = SELLER_PUBLIC_RECORDS.catalogMs;

async function until(done: () => boolean) {
  const end = performance.now() + 2000;
  while (!done() && performance.now() < end) await delay(5);
  assert.ok(done());
}

async function checkedSeller(
  t: TestContext,
  timing?: { tickMs?: number; timeoutMs?: number },
) {
  let now = PUBLIC_TEST_NOW;
  const run = await offerControlFixture(
    undefined,
    undefined,
    () => now,
    CATALOG_MS,
  );
  const { live } = run.a;
  run.b.set({ validUntil: 0 });
  const check = heldEngineCheck(live, () => now, timing);
  await run.records.refresh();
  t.after(async () => {
    check.finish();
    await run.set.stop();
  });
  let id = 0;
  const price = async () => {
    try {
      const response = await run.quote(live, ++id);
      return response.error?.code ?? 'price';
    } catch (error) {
      return (error as { code?: string }).code;
    }
  };
  return {
    ...run,
    live,
    check,
    price,
    pass: (ms: number) => {
      now += ms;
    },
  };
}

void test('a running engine check changes nothing the seller already said', async (t) => {
  const { check, price, records, set } = await checkedSeller(t);
  const catalog = records.current();
  const before = set.readiness();
  const { done } = await check.begin();
  assert.equal(await price(), 'price');
  assert.equal(records.current(), catalog);
  assert.deepEqual(set.readiness(), before);
  await records.presence();
  check.finish();
  assert.equal(await done, true);
  await records.refresh();
  assert.equal(set.readiness().validUntil, PUBLIC_TEST_NOW + OFFER_LIFETIME_MS);
  assert.equal(await price(), 'price');
  assert.equal(check.started(), 1);
});

for (const [name, result] of [
  ['fails', new Error('Synthetic dead engine')],
  ['finds another model', { digest: 'another' }],
] as const)
  void test(`a check that ${name} closes the catalog and prices at once, until one passes`, async (t) => {
    const { check, price, records } = await checkedSeller(t);
    const failing = await check.begin();
    assert.equal(await price(), 'price');
    check.finish(result);
    assert.equal(await failing.done, false);
    assert.throws(() => records.current(), { code: CONTROL_CODES.EXPIRED });
    assert.equal(await price(), CONTROL_CODES.EXPIRED);
    const passing = await check.begin();
    assert.equal(await price(), CONTROL_CODES.BUSY);
    check.finish();
    assert.equal(await passing.done, true);
    await records.refresh();
    assert.equal(await price(), 'price');
  });

void test('a check that hangs past the end of the previous one closes the seller and keeps the only slot', async (t) => {
  const timeoutMs = 300;
  const { check, price, pass, records, set } = await checkedSeller(t, {
    timeoutMs,
  });
  const { done, signal } = await check.begin();
  assert.equal(await price(), 'price');
  pass(CHECK_LEFT_MS);
  assert.equal(await price(), CONTROL_CODES.BUSY);
  assert.equal(await done, false);
  assert.equal(signal.aborted, true);
  assert.equal(await price(), CONTROL_CODES.EXPIRED);
  assert.equal(set.readiness().validUntil, 0);
  assert.equal(await check.observation.tick(), false);
  assert.equal(check.started(), 1);
  check.finish();
  await delay(0);
  assert.equal(await price(), CONTROL_CODES.EXPIRED);
  const next = await check.begin();
  check.finish();
  assert.equal(await next.done, true);
  await records.refresh();
  assert.equal(await price(), 'price');
  assert.equal(check.most(), 1);
});

void test('a check that reaches its deadline closes the seller although the previous one was still valid', async (t) => {
  const { check, price } = await checkedSeller(t, { timeoutMs: 20 });
  const { done } = await check.begin();
  assert.equal(await done, false);
  assert.equal(await price(), CONTROL_CODES.EXPIRED);
  check.finish();
  await delay(0);
  assert.equal(await price(), CONTROL_CODES.EXPIRED);
});

void test('a question that reaches the engine after its check failed is not answered, and the next good check opens it', async (t) => {
  const { check, live } = await checkedSeller(t);
  const failing = await check.begin();
  check.finish(new Error('Synthetic dead engine'));
  assert.equal(await failing.done, false);
  await assert.rejects(live.engine.generate(QUESTION), {
    code: ENGINE_ERROR_CODES.UNAVAILABLE,
  });
  const passing = await check.begin();
  check.finish();
  assert.equal(await passing.done, true);
  await live.engine.generate(QUESTION);
});

void test('a check starts when the previous one ends in a pause, without waiting for the next tick', async (t) => {
  const leftMs = 40;
  const { check, live, pass, price, records, set } = await checkedSeller(t, {
    tickMs: 60_000,
  });
  pass(CHECK_LEFT_MS - leftMs);
  set.start(() => records.refresh());
  await live.engine.generate(QUESTION);
  await records.refresh();
  assert.equal(check.started(), 0);
  pass(leftMs);
  await until(() => check.started() === 1);
  assert.equal(await price(), CONTROL_CODES.BUSY);
});

void test('one loop keeps running after a long check', async (t) => {
  const tickMs = 10;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { check, set } = await checkedSeller(t, { tickMs });
  let refreshed = 0;
  const turn = async () => {
    t.mock.timers.tick(tickMs);
    await new Promise((resolve) => setImmediate(resolve));
  };
  set.start(async () => {
    refreshed++;
  });
  for (let count = 0; count < 4; count++) await turn();
  check.finish();
  await turn();
  const before = refreshed;
  for (let count = 0; count < 3; count++) await turn();
  assert.equal(refreshed - before, 3);
  assert.equal(check.started(), 1);
});

void test('during a long check the catalog is signed again before it expires, and no second check starts', async (t) => {
  const { check, price, pass, records, set } = await checkedSeller(t, {
    tickMs: 5,
  });
  const first = records.current().record.expiresAt;
  set.start(() => records.refresh());
  await check.signal();
  pass(LONG_CHECK_MS);
  await until(() => records.current().record.expiresAt > first);
  assert.equal(await price(), 'price');
  assert.equal(check.started(), 1);
  check.finish();
  await until(
    () => set.readiness().validUntil > PUBLIC_TEST_NOW + OFFER_LIFETIME_MS,
  );
  await delay(50);
  assert.equal(check.started(), 1);
  assert.equal(check.most(), 1);
});

void test('a question cancels a running check and the seller keeps the previous one', async (t) => {
  const { check, live, price, records, set } = await checkedSeller(t);
  const { validUntil } = set.readiness();
  const { done, signal } = await check.begin();
  await live.engine.generate(QUESTION);
  assert.equal(signal.aborted, true);
  assert.equal(await done, false);
  check.finish(new Error('Synthetic cancelled check'));
  await delay(0);
  await records.refresh();
  assert.equal(set.readiness().validUntil, validUntil);
  assert.equal(await price(), 'price');
});

void test('the seller gives no price while a cancelled check still holds the engine, and then opens by itself', async (t) => {
  const { check, live, price, set, records } = await checkedSeller(t, {
    tickMs: 60_000,
  });
  set.start(() => records.refresh());
  await check.begin();
  await live.engine.generate(QUESTION);
  assert.equal(await price(), CONTROL_CODES.EXPIRED);
  await assert.rejects(live.engine.generate(QUESTION), {
    code: ENGINE_ERROR_CODES.UNAVAILABLE,
  });
  check.finish();
  for (let turn = 0; turn < 100 && (await price()) !== 'price'; turn++)
    await delay(5);
  assert.equal(await price(), 'price');
  assert.equal(check.started(), 1);
});

void test('an answer that outlives the previous check starts the next one as soon as it ends', async (t) => {
  const { check, pass, price, records, set } = await checkedSeller(t, {
    tickMs: 60_000,
  });
  set.start(() => records.refresh());
  const answer = batchDeferred<void>();
  const asked = check.answering(answer.promise);
  pass(CHECK_LEFT_MS);
  answer.resolve();
  await asked;
  await until(() => check.started() === 1);
  assert.equal(await price(), CONTROL_CODES.BUSY);
  check.finish();
  await until(() => set.readiness().validUntil > 0);
});

for (const [name, waitMs, withdrawn] of [
  ['its catalog ends', CATALOG_MS, false],
  ['its previous check ends', CHECK_LEFT_MS, false],
  ['it leaves the index', 0, true],
] as const)
  void test(`a seller that is answering stays busy when ${name}`, async (t) => {
    const { check, pass, price, records, set } = await checkedSeller(t, {
      tickMs: 60_000,
    });
    set.start(() => records.refresh());
    const answer = batchDeferred<void>();
    const asked = check.answering(answer.promise);
    assert.equal(await price(), CONTROL_CODES.BUSY);
    pass(waitMs);
    if (withdrawn) await records.withdraw();
    assert.equal(await price(), CONTROL_CODES.BUSY);
    answer.resolve();
    await asked;
    check.finish();
    for (let turn = 0; turn < 100 && (await price()) !== 'price'; turn++)
      await delay(5);
    assert.equal(await price(), 'price');
  });
