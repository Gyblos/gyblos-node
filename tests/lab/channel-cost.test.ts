import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createCosts, validateCosts } from './channel-cost-samples';

void test('channel costs count only timed windows and do not add overlapping or nested waits', async () => {
  let now = 0;
  const meter = createCosts(() => now);
  const encode = meter.sync('serialize', () => {
    now += 2;
    return 'ñ';
  });
  encode();
  const nested = meter.async('write', async () => {
    now += 1;
    await Promise.resolve();
    now += 1;
  });
  const publish = meter.async('publish', async () => {
    await nested();
    now += 2;
  });
  await meter.burst(async () => {
    const writing = publish();
    assert.equal(encode(), 'ñ');
    await writing;
  });
  now += 50;
  await meter.burst(async () => encode());
  const data = meter.report();
  assert.equal(data.elapsedMs, 8);
  assert.equal(data.coveredMs, 8);
  assert.equal(data.bytes, 4);
  assert.equal(data.phases.serialize?.count, 2);
  assert.equal(data.phases.serialize?.totalMs, 4);
  assert.equal(data.phases.publish?.totalMs, 6);
  assert.equal(data.phases.write?.totalMs, 4);
  assert.equal(data.phases.write?.p95Ms, 4);
  assert.throws(() => validateCosts(data, 2));
  assert.equal(meter.report().elapsedMs, 0);
});

void test('channel costs preserve errors, exclude data and leave later calls unmeasured', async () => {
  const meter = createCosts();
  const canary = 'PRIVATE-CANARY';
  const error = new Error(canary);
  await assert.rejects(
    meter.burst(
      meter.async('verify', async () => {
        throw error;
      }),
    ),
    (e) => e === error,
  );
  meter.sync('serialize', () => canary)();
  const result = meter.report();
  assert.equal(result.phases.verify?.count, 1);
  assert.equal(result.phases.serialize, undefined);
  assert.ok(!JSON.stringify(result).includes(canary));
});

void test('durability and journal CPU intervals report union coverage with scoped child operations', async () => {
  let now = 0;
  const meter = createCosts(() => now);
  const flush = meter.async(
    'fileSync',
    async () => {
      now += 1;
      await Promise.resolve();
      now += 1;
    },
    'publish',
  );
  const directory = meter.async(
    'dirSync',
    async () => {
      now += 1;
      await Promise.resolve();
      now += 1;
    },
    'publish',
  );
  const save = meter.async('publish', async () =>
    Promise.all([flush(), directory()]),
  );
  await meter.burst(async () => {
    await flush();
    await save();
    meter.sync('clone', () => {
      now += 1;
    })();
    meter.sync('validate', () => {
      now += 3;
    })();
  });
  const data = meter.report();
  assert.equal(data.phases.fileSync?.count, 1);
  assert.equal(data.flushMs, 4);
  assert.equal(data.journalSyncMs, 4);
  assert.equal(data.elapsedMs, 10);
});

function series(count: number) {
  return { count, totalMs: count, coveredMs: count, p50Ms: 1, p95Ms: 1 };
}

function profile(requests: number, holdPublish: number, vouchers = requests) {
  const writes = 5 * vouchers + holdPublish;
  const logical = 5 * vouchers + 2 * requests;
  return {
    ...createCosts().report(),
    elapsedMs: 200,
    bytes: 1000,
    snapshotBytes: 354,
    phases: {
      sign: series(vouchers),
      edSign: series(vouchers),
      verify: series(vouchers),
      edVerify: series(vouchers),
      mint: series(vouchers),
      channel: series(vouchers),
      holdPublish: series(holdPublish),
      publish: series(writes),
      write: series(writes),
      fileSync: series(writes),
      dirSync: series(writes),
      rename: series(writes),
      serialize: series(writes),
      prepare: series(writes),
      validate: series(logical),
      lock: series(writes + vouchers),
      clone: series(2 * logical),
      budget: series(2 * requests),
    },
  };
}

void test('a profile with lost probes cannot pass as a cheaper journal', () => {
  const sample = profile(1, 2);
  validateCosts(sample, 1);
  assert.throws(() => validateCosts({ ...sample, snapshotBytes: 0 }, 1));
  assert.throws(() => validateCosts({ ...sample, snapshotBytes: 1001 }, 1));
  for (const phase of [
    'lock',
    'clone',
    'budget',
    'holdPublish',
    'validate',
    'edSign',
    'prepare',
    'fileSync',
    'mint',
  ] as const) {
    const phases = {
      ...sample.phases,
      [phase]: series(sample.phases[phase].count - 1),
    };
    assert.throws(
      () => validateCosts({ ...sample, phases }, 1),
      { name: 'AssertionError' },
      phase,
    );
  }
});

void test('C03 counts durable hold batches independently of per-request validation on both peers', () => {
  validateCosts(profile(16, 2), 16);
  validateCosts(profile(17, 4), 17);
  validateCosts(profile(500, 1000, 1500), 500);
  const sample = profile(500, 64, 1500);
  validateCosts(sample, 500);
  assert.equal(sample.phases.publish.count, 7564);
  assert.equal(sample.phases.validate.count, 8500);
  for (const count of [0, 63, 1001])
    assert.throws(
      () => validateCosts(profile(500, count, 1500), 500),
      /holdPublish/,
    );
  for (const phase of [
    'budget',
    'validate',
    'clone',
    'holdPublish',
    'publish',
    'write',
    'fileSync',
    'serialize',
    'rename',
    'prepare',
    'lock',
  ] as const) {
    const phases = {
      ...sample.phases,
      [phase]: series(sample.phases[phase].count - 1),
    };
    assert.throws(
      () => validateCosts({ ...sample, phases }, 500),
      { name: 'AssertionError' },
      phase,
    );
  }
});

void test('channel costs count the UTF-8 bytes handed to successful journal writes separately from the logical state', async () => {
  const meter = createCosts();
  const canary = 'private-ñ';
  const snapshot = meter.async(
    'write',
    async (text: string) => text,
    'publish',
  );
  const save = meter.async('publish', async () => snapshot(canary));
  await meter.burst(async () => {
    await snapshot(canary);
    meter.sync('serialize', () => canary.repeat(3))();
    await save();
  });
  const data = meter.report();
  assert.equal(data.bytes, 30);
  assert.equal(data.snapshotBytes, 10);
  assert.equal(data.phases.write?.count, 1);
  assert.ok(!JSON.stringify(data).includes(canary));
  assert.equal(meter.report().snapshotBytes, 0);
});
