// Exercises bounded background readiness with synthetic clocks/engines; never starts a node or payments.
import assert from 'node:assert/strict';
import test from 'node:test';

import { observeControlReadiness } from '@gyblos/node/control-readiness';
import {
  ENGINE_DONE_REASONS,
  ENGINE_ERROR_CODES,
  FREE_EXECUTION_CODES,
  MODEL_IDENTITIES,
} from '@gyblos/protocol/constants';
import { EngineError, type Engine } from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { batchDeferred } from './support/batch-deferred';

function fixture() {
  let now = 10000;
  let checks = 0;
  const model = { name: 'synthetic', digest: 'synthetic', contextTokens: 2048 };
  const result = {
    text: '',
    finishReason: ENGINE_DONE_REASONS.STOP,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      totalDurationNs: 0,
      loadDurationNs: 0,
      inputDurationNs: 0,
      outputDurationNs: 0,
    },
  };
  const engine: Engine = {
    describe: async () => model,
    capabilities: () => ({
      reportsUsage: true,
      logprobs: false,
      cancellable: true,
      recountable: true,
      modelIdentity: MODEL_IDENTITIES.DIGEST,
    }),
    generate: async () => result,
  };
  const options = {
    model,
    renewBeforeMs: 20,
    tickMs: 5,
    timeoutMs: 15,
    check: async (_signal: AbortSignal) => {
      checks++;
      return { model, offerExpiresAt: now + 100 };
    },
  };
  const observed = observeControlReadiness(
    engine,
    now + 100,
    () => now,
    options,
  );
  return {
    observed,
    engine,
    options,
    model,
    result,
    checks: () => checks,
    setNow: (value: number) => {
      now = value;
    },
  };
}

function holdCheck(source: ReturnType<typeof fixture>) {
  const started = batchDeferred<AbortSignal>();
  const finish = batchDeferred<void>();
  source.options.check = async (signal) => {
    started.resolve(signal);
    await finish.promise;
    return { model: source.model, offerExpiresAt: 10500 };
  };
  return { started: started.promise, finish: finish.resolve };
}

void test('renewal extends only a freshly checked deadline and changes observation generation', async () => {
  const source = fixture();
  const before = source.observed.readiness();
  assert.equal(await source.observed.tick(), false);
  assert.equal(source.checks(), 0);
  source.setNow(10080);
  assert.equal(await source.observed.tick(), true);
  const after = source.observed.readiness();
  assert.equal(after.observedAt, 10080);
  assert.equal(after.validUntil, 10180);
  assert.ok(after.generation > before.generation);
  await source.observed.stop();
});

void test('expired readiness can recover; a failed check never extends it', async () => {
  const source = fixture();
  source.setNow(10100);
  source.options.check = async () => {
    throw new Error('PRIVATE_FAILURE');
  };
  assert.equal(await source.observed.tick(), false);
  assert.ok(source.observed.readiness().validUntil <= 10100);
  source.options.check = async () => ({
    model: source.model,
    offerExpiresAt: 10200,
  });
  assert.equal(await source.observed.tick(), true);
  assert.equal(source.observed.readiness().validUntil, 10200);
  await source.observed.stop();
});

void test('active inference prevents a readiness check and recovery does not repeat inference', async () => {
  const source = fixture();
  let finish!: () => void;
  source.engine.generate = async () => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return source.result;
  };
  const generating = source.observed.engine.generate({
    prompt: 'synthetic',
    maxTokens: 1,
  });
  source.setNow(10100);
  assert.equal(await source.observed.tick(), false);
  assert.equal(source.checks(), 0);
  assert.equal(source.observed.readiness().busy, true);
  finish();
  await generating;
  assert.equal(await source.observed.tick(), true);
  assert.equal(source.checks(), 1);
  await source.observed.stop();
});

void test('inference cancels a pending check; its late success cannot restore readiness', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const source = fixture();
  const { started, finish } = holdCheck(source);
  source.setNow(10080);
  const checking = source.observed.tick();
  const deadline = setImmediate(() =>
    context.mock.timers.tick(source.options.timeoutMs),
  );
  context.after(() => clearImmediate(deadline));
  const signal = await started;
  assert.equal(signal.aborted, false);
  await source.observed.engine.generate({ prompt: 'synthetic', maxTokens: 1 });
  assert.equal(signal.aborted, true);
  finish();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await checking, false);
  assert.ok(source.observed.readiness().validUntil <= 10080);
  await source.observed.stop();
});

void test('timed out checks retain their actual work slot until settlement without queued retries', async () => {
  const source = fixture();
  const recover = source.options.check;
  const { finish } = holdCheck(source);
  source.setNow(10100);
  const checking = source.observed.tick();
  assert.equal(source.observed.readiness().busy, true);
  assert.equal(await checking, false);
  assert.equal(source.observed.readiness().busy, false);
  assert.equal(source.observed.readiness().validUntil, 0);
  await assert.rejects(
    source.observed.engine.generate({ prompt: 'synthetic', maxTokens: 1 }),
    { code: ENGINE_ERROR_CODES.UNAVAILABLE },
  );
  source.options.check = recover;
  for (let index = 0; index < 10; index++)
    assert.equal(await source.observed.tick(), false);
  assert.equal(source.checks(), 0);
  finish();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(source.observed.readiness().validUntil, 0);
  assert.equal(await source.observed.tick(), true);
  assert.equal(source.observed.readiness().validUntil, 10200);
  await source.observed.stop();
});

void test('changed model identity, expired results and backwards clocks fail closed', async () => {
  for (const field of ['name', 'digest', 'contextTokens', 'expiry', 'clock']) {
    const source = fixture();
    source.setNow(10080);
    source.options.check = async () => {
      const model = { ...source.model };
      if (field === 'name') model.name = 'other';
      if (field === 'digest') model.digest = 'other';
      if (field === 'contextTokens') model.contextTokens = 4096;
      if (field === 'clock') source.setNow(10079);
      return { model, offerExpiresAt: field === 'expiry' ? 10080 : 10200 };
    };
    assert.equal(await source.observed.tick(), false, field);
    assert.ok(source.observed.readiness().validUntil <= 10080);
    await source.observed.stop();
  }
});

void test('stop invalidates immediately and rejects a late successful check', async () => {
  const source = fixture();
  const { started, finish } = holdCheck(source);
  source.setNow(10080);
  const checking = source.observed.tick();
  assert.equal((await started).aborted, false);
  await source.observed.stop();
  assert.ok(source.observed.readiness().validUntil <= 10080);
  finish();
  assert.equal(await checking, false);
  assert.equal(await source.observed.tick(), false);
});

void test('scheduled idle observation refreshes records after busy without another warmup', async () => {
  const source = fixture();
  let updated = 0;
  try {
    await source.observed.engine.generate({
      prompt: 'synthetic',
      maxTokens: 1,
    });
    source.observed.start(async () => {
      updated++;
    });
    const until = Date.now() + 1000;
    while (!updated && Date.now() < until)
      await new Promise((resolve) => setTimeout(resolve, 5));
    assert.ok(updated > 0);
    assert.equal(source.checks(), 0);
  } finally {
    await source.observed.stop();
  }
});

void test('records are refreshed as soon as an answer ends, without waiting a tick or checking the engine', async () => {
  const source = fixture();
  source.options.tickMs = 60000;
  let updated = 0;
  try {
    source.observed.start(async () => {
      updated++;
    });
    await source.observed.engine.generate({
      prompt: 'synthetic',
      maxTokens: 1,
    });
    const until = Date.now() + 1000;
    while (!updated && Date.now() < until)
      await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(updated, 1);
    assert.equal(source.checks(), 0);
  } finally {
    await source.observed.stop();
  }
});

void test('failed inference invalidates the observation without retrying or changing the original error', async () => {
  const source = fixture();
  const failure = new Error('synthetic inference failure');
  let calls = 0;
  source.engine.generate = async () => {
    calls++;
    throw failure;
  };
  await assert.rejects(
    source.observed.engine.generate({ prompt: 'synthetic', maxTokens: 1 }),
    (error) => error === failure,
  );
  assert.equal(calls, 1);
  assert.ok(source.observed.readiness().validUntil <= 10000);
  assert.equal(await source.observed.tick(), true);
  await source.observed.stop();
});

void test('stop and inference abort clear the deadline timer even while the actual check ignores cancellation', async (context) => {
  const clear = context.mock.method(globalThis, 'clearTimeout');
  for (const mode of ['stop', 'inference']) {
    const source = fixture();
    const { started, finish } = holdCheck(source);
    source.setNow(10080);
    const checking = source.observed.tick();
    assert.equal((await started).aborted, false);
    const before = clear.mock.calls.filter(
      (call) => call.arguments[0] !== undefined,
    ).length;
    try {
      if (mode === 'stop') await source.observed.stop();
      else
        await source.observed.engine.generate({
          prompt: 'synthetic',
          maxTokens: 1,
        });
      assert.equal(await checking, false);
      const after = clear.mock.calls.filter(
        (call) => call.arguments[0] !== undefined,
      ).length;
      assert.ok(after > before, mode);
      assert.equal(await source.observed.tick(), false);
    } finally {
      finish();
      await new Promise((resolve) => setImmediate(resolve));
      await source.observed.stop();
    }
  }
});

void test('a caller abort keeps readiness for other buyers', async () => {
  const source = fixture();
  let fail!: (error: unknown) => void;
  source.engine.generate = () =>
    new Promise((_resolve, reject) => {
      fail = reject;
    });
  const cut = new AbortController();
  const cutting = source.observed.engine.generate({
    prompt: 'synthetic',
    maxTokens: 1,
    signal: cut.signal,
  });
  cut.abort();
  const released = source.observed.readiness();
  assert.equal(released.busy, false);
  assert.equal(released.validUntil, 0);
  fail(cut.signal.reason);
  await assert.rejects(cutting, (error) => error === cut.signal.reason);
  assert.equal(source.observed.readiness().validUntil, 10100);
  await source.observed.stop();
});

void test('an engine failure checks again at once instead of waiting a tick', async () => {
  const source = fixture();
  source.options.tickMs = 60000;
  source.engine.generate = async () => {
    throw new EngineError(ENGINE_ERROR_CODES.UNAVAILABLE);
  };
  try {
    source.observed.start();
    await assert.rejects(
      source.observed.engine.generate({ prompt: 'synthetic', maxTokens: 1 }),
      EngineError,
    );
    const until = Date.now() + 1000;
    while (!source.observed.readiness().validUntil && Date.now() < until)
      await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(source.checks(), 1);
    assert.equal(source.observed.readiness().validUntil, 10100);
  } finally {
    await source.observed.stop();
  }
});

void test('a seller deadline abort still invalidates readiness', async () => {
  for (const code of [
    PAID_EXECUTION_CODES.TIMEOUT,
    FREE_EXECUTION_CODES.TIMEOUT,
  ]) {
    const source = fixture();
    let fail!: (error: unknown) => void;
    source.engine.generate = () =>
      new Promise((_resolve, reject) => {
        fail = reject;
      });
    const deadline = new AbortController();
    const timeout = Object.assign(new Error(code), { code });
    const running = source.observed.engine.generate({
      prompt: 'synthetic',
      maxTokens: 1,
      signal: deadline.signal,
    });
    deadline.abort(timeout);
    assert.equal(source.observed.readiness().busy, false);
    assert.ok(source.observed.readiness().validUntil <= 10000, code);
    assert.equal(await source.observed.tick(), false);
    assert.equal(source.checks(), 0);
    fail(timeout);
    await assert.rejects(running, (error) => error === timeout);
    assert.equal(await source.observed.tick(), true);
    assert.equal(source.checks(), 1);
    await source.observed.stop();
  }
});

void test('an engine failure during other inference checks again once the seller is idle', async () => {
  const source = fixture();
  source.options.tickMs = 60000;
  let finish!: () => void;
  let calls = 0;
  source.engine.generate = async () => {
    calls++;
    if (calls === 2) throw new EngineError(ENGINE_ERROR_CODES.UNAVAILABLE);
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return source.result;
  };
  try {
    source.observed.start();
    const longer = source.observed.engine.generate({
      prompt: 'synthetic',
      maxTokens: 1,
    });
    await assert.rejects(
      source.observed.engine.generate({ prompt: 'synthetic', maxTokens: 1 }),
      EngineError,
    );
    assert.equal(source.checks(), 0);
    finish();
    await longer;
    const until = Date.now() + 1000;
    while (!source.observed.readiness().validUntil && Date.now() < until)
      await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(source.checks(), 1);
    assert.equal(source.observed.readiness().validUntil, 10100);
  } finally {
    await source.observed.stop();
  }
});
