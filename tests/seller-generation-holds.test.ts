import assert from 'node:assert/strict';
import test from 'node:test';

import { GenerationSlots } from '@gyblos/core/generation-slots';
import {
  observeControlReadiness,
  type GenerationHold,
} from '@gyblos/node/control-readiness';
import {
  ENGINE_DONE_REASONS,
  ENGINE_ERROR_CODES,
  MODEL_IDENTITIES,
} from '@gyblos/protocol/constants';
import type { Engine, EngineResult } from '@gyblos/protocol/engine';

const START = 10_000;
const VALID_MS = 1000;
const TICK_MS = 60_000;
const RESULT: EngineResult = {
  text: 'answer',
  finishReason: ENGINE_DONE_REASONS.STOP,
  usage: {
    inputTokens: 1,
    outputTokens: 1,
    totalDurationNs: 0,
    loadDurationNs: 0,
    inputDurationNs: 0,
    outputDurationNs: 0,
  },
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

function seller(
  t: test.TestContext,
  perOffer: number,
  slots = new GenerationSlots(perOffer),
) {
  let now = START;
  const model = { name: 'synthetic', digest: 'synthetic', contextTokens: 2048 };
  const calls: ReturnType<typeof deferred<EngineResult>>[] = [];
  const checks: ReturnType<typeof deferred<void>>[] = [];
  const engine: Engine = {
    describe: async () => model,
    capabilities: () => ({
      reportsUsage: true,
      logprobs: false,
      cancellable: true,
      recountable: true,
      modelIdentity: MODEL_IDENTITIES.DIGEST,
    }),
    generate: () => {
      const call = deferred<EngineResult>();
      calls.push(call);
      return call.promise;
    },
  };
  const observed = observeControlReadiness(
    engine,
    now + VALID_MS,
    () => now,
    {
      model,
      renewBeforeMs: 100,
      tickMs: TICK_MS,
      timeoutMs: 60_000,
      check: async () => {
        const check = deferred<void>();
        checks.push(check);
        await check.promise;
        return { model, offerExpiresAt: now + VALID_MS };
      },
    },
    { perOffer, slots },
  );
  t.after(async () => {
    for (const check of checks) check.resolve();
    await observed.stop();
  });
  return {
    observed,
    calls,
    checks,
    pass: (ms: number) => {
      now += ms;
    },
    listed: () => observed.readiness().validUntil > now,
    full: () => observed.readiness().busy,
    hold() {
      const hold = observed.reserve();
      assert.ok(hold);
      return hold;
    },
  };
}

function generate(hold: GenerationHold, signal?: AbortSignal) {
  return hold.engine.generate({ prompt: 'synthetic', maxTokens: 1, signal });
}

void test('a reserved slot counts before the engine starts and its owner still sees the offer free', (t) => {
  const f = seller(t, 2);
  const first = f.hold();
  assert.equal(f.full(), false);
  const second = f.hold();
  assert.equal(f.full(), true);
  assert.equal(f.observed.reserve(), undefined);
  assert.equal(second.readiness().busy, false);
  first.release();
  first.release();
  f.hold();
  assert.equal(f.observed.reserve(), undefined);
});

void test('a cancelled request keeps its slot until the engine stops, whatever its caller does', async (t) => {
  const f = seller(t, 2);
  for (let attempt = 0; attempt < 2; attempt++) {
    const hold = f.hold();
    const cut = new AbortController();
    const work = generate(hold, cut.signal);
    cut.abort();
    hold.release();
    void work.catch(() => {});
  }
  assert.equal(f.calls.length, 2);
  assert.equal(f.observed.reserve(), undefined);
  f.calls[0]!.resolve(RESULT);
  await settle();
  assert.equal(f.listed(), true);
  f.hold().release();
  f.calls[1]!.resolve(RESULT);
  await settle();
});

void test('a slot is free once its answer is generated, while the request is still being billed', async (t) => {
  const f = seller(t, 2);
  const hold = f.hold();
  const work = generate(hold);
  f.calls[0]!.resolve(RESULT);
  await work;
  f.hold();
  f.hold();
  hold.release();
  assert.equal(f.observed.reserve(), undefined);
});

void test('one reservation runs one generation', async (t) => {
  const f = seller(t, 2);
  const hold = f.hold();
  const work = generate(hold);
  await assert.rejects(generate(hold), {
    code: ENGINE_ERROR_CODES.UNAVAILABLE,
  });
  f.calls[0]!.resolve(RESULT);
  await work;
  const unused = f.hold();
  unused.release();
  await assert.rejects(generate(unused), {
    code: ENGINE_ERROR_CODES.UNAVAILABLE,
  });
  assert.equal(f.calls.length, 1);
});

void test('two offers share the seller limit', (t) => {
  const slots = new GenerationSlots(2);
  const left = seller(t, 2, slots);
  const right = seller(t, 2, slots);
  const first = left.hold();
  right.hold();
  assert.equal(left.full(), true);
  assert.equal(right.full(), true);
  assert.equal(right.observed.reserve(), undefined);
  first.release();
  right.hold();
  assert.equal(left.observed.reserve(), undefined);
});

void test('with its own slot an offer in use leaves every other offer free', async (t) => {
  const left = seller(t, 1);
  const right = seller(t, 1);
  const hold = left.hold();
  assert.equal(left.full(), true);
  assert.equal(right.full(), false);
  const work = generate(hold);
  const beside = generate(right.hold());
  left.calls[0]!.resolve(RESULT);
  right.calls[0]!.resolve(RESULT);
  await Promise.all([work, beside]);
  assert.equal(left.full(), false);
});

void test('a request cancelled before its engine starts lets a due check run at once', async (t) => {
  const f = seller(t, 2);
  f.observed.start();
  const holds = [f.hold(), f.hold()];
  f.pass(VALID_MS - 50);
  await assert.rejects(generate(holds[0]!, AbortSignal.abort()));
  await settle();
  assert.equal(f.checks.length, 1);
  assert.equal(f.calls.length, 0);
});

void test('a due renewal takes the next slot that frees and the offer stays listed meanwhile', async (t) => {
  const f = seller(t, 2);
  f.observed.start();
  const work = [f.hold(), f.hold()].map((hold) => generate(hold));
  f.pass(VALID_MS - 50);
  assert.equal(await f.observed.tick(), false);
  f.calls[0]!.resolve(RESULT);
  await work[0];
  await settle();
  assert.equal(f.checks.length, 1);
  assert.equal(f.listed(), true);
  f.checks[0]!.resolve();
  await settle();
  assert.ok(f.observed.readiness().validUntil >= START + 2 * VALID_MS - 50);
  f.hold().release();
  f.calls[1]!.resolve(RESULT);
  await work[1];
});

void test('an offer without requests renews in the slot another offer frees', async (t) => {
  const slots = new GenerationSlots(1);
  const busy = seller(t, 1, slots);
  const idle = seller(t, 1, slots);
  idle.observed.start();
  const work = generate(busy.hold());
  idle.pass(VALID_MS - 50);
  assert.equal(await idle.observed.tick(), false);
  assert.equal(idle.listed(), true);
  busy.calls[0]!.resolve(RESULT);
  await work;
  await settle();
  assert.equal(idle.checks.length, 1);
  idle.checks[0]!.resolve();
  await settle();
  assert.ok(idle.observed.readiness().validUntil >= START + 2 * VALID_MS - 50);
});

void test('a request for one offer takes the place of the check of another', async (t) => {
  const slots = new GenerationSlots(1);
  const asked = seller(t, 1, slots);
  const checked = seller(t, 1, slots);
  checked.pass(VALID_MS - 50);
  const checking = checked.observed.tick();
  await settle();
  assert.equal(checked.checks.length, 1);
  assert.equal(asked.full(), false);
  const hold = asked.hold();
  assert.equal(await checking, false);
  assert.equal(checked.listed(), true);
  assert.equal(checked.full(), true);
  const work = generate(hold);
  assert.equal(asked.calls.length, 0);
  checked.checks[0]!.resolve();
  await settle();
  asked.calls[0]!.resolve(RESULT);
  await work;
});

void test('a failing engine leaves the listing when its check fails, and only then', async (t) => {
  const f = seller(t, 2);
  f.observed.start();
  const healthy = generate(f.hold());
  const failed = generate(f.hold());
  f.calls[1]!.reject(new Error('synthetic 503'));
  await assert.rejects(failed);
  await settle();
  assert.equal(f.checks.length, 1);
  assert.equal(f.listed(), true);
  f.checks[0]!.reject(new Error('synthetic dead engine'));
  await settle();
  assert.equal(f.listed(), false);
  f.calls[0]!.resolve(RESULT);
  await healthy;
});

void test('many failures start one check at a time, at most one per tick', async (t) => {
  const f = seller(t, 4);
  f.observed.start();
  const fail = async () => {
    const work = generate(f.hold());
    f.calls.at(-1)!.reject(new Error('synthetic 429'));
    await assert.rejects(work);
    await settle();
  };
  await fail();
  await fail();
  assert.equal(f.checks.length, 1);
  f.checks[0]!.resolve();
  await settle();
  await fail();
  await fail();
  assert.equal(f.checks.length, 1);
  assert.equal(f.listed(), true);
  f.pass(TICK_MS);
  await fail();
  assert.equal(f.checks.length, 2);
});

void test('a slot freed while an offer refreshes the catalog starts its due check right after', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const slots = new GenerationSlots(2);
  const busy = seller(t, 2, slots);
  const due = seller(t, 2, slots);
  const refresh = deferred<void>();
  due.observed.start(() => refresh.promise);
  t.mock.timers.tick(TICK_MS);
  await settle();
  const work = [busy.hold(), busy.hold()].map((hold) => generate(hold));
  due.pass(VALID_MS - 50);
  assert.equal(await due.observed.tick(), false);
  busy.calls[0]!.resolve(RESULT);
  await work[0];
  await settle();
  assert.equal(due.checks.length, 0);
  refresh.resolve();
  await settle();
  assert.equal(due.checks.length, 1);
  busy.calls[1]!.resolve(RESULT);
  await work[1];
});

void test('an offer full of its own requests checks right after the catalog refresh in which one ends', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = seller(t, 2);
  const refresh = deferred<void>();
  f.observed.start(() => refresh.promise);
  t.mock.timers.tick(TICK_MS);
  await settle();
  const work = [f.hold(), f.hold()].map((hold) => generate(hold));
  f.pass(VALID_MS - 50);
  f.calls[0]!.resolve(RESULT);
  await work[0];
  await settle();
  assert.equal(f.checks.length, 0);
  refresh.resolve();
  await settle();
  assert.equal(f.checks.length, 1);
  f.calls[1]!.resolve(RESULT);
  await work[1];
});

void test('with a limit of one an idle offer keeps the catalog fresh while another answers', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const slots = new GenerationSlots(1);
  const busy = seller(t, 1, slots);
  const idle = seller(t, 1, slots);
  let refreshes = 0;
  idle.observed.start(async () => {
    refreshes++;
  });
  const work = generate(busy.hold());
  t.mock.timers.tick(TICK_MS);
  await settle();
  assert.equal(refreshes, 1);
  busy.calls[0]!.resolve(RESULT);
  await work;
});

for (const sibling of [false, true])
  void test(`a one-slot model waits for its cancelled check to settle, sibling took check: ${sibling}`, async (t) => {
    const slots = new GenerationSlots(2);
    const model = seller(t, 1, slots);
    const other = seller(t, 2, slots);
    const first = sibling ? other.hold() : undefined;
    model.pass(VALID_MS - 50);
    const checking = model.observed.tick();
    await settle();
    assert.equal(model.checks.length, 1);
    const borrowed = sibling ? other.hold() : undefined;
    first?.release();
    const work = generate(model.hold());
    await settle();
    const early = model.calls.length;
    const spare = sibling ? undefined : other.observed.reserve();
    model.checks[0]!.resolve();
    await settle();
    assert.equal(model.calls.length, 1);
    model.calls[0]!.resolve(RESULT);
    borrowed?.release();
    spare?.release();
    await work;
    assert.equal(await checking, false);
    assert.equal(early, 0);
    if (!sibling) assert.ok(spare);
    assert.equal(model.full(), false);
  });
