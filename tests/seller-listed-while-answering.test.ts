import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { OFFER_LIFETIME_MS } from '@gyblos/core/constants';
import { GenerationSlots } from '@gyblos/core/generation-slots';
import {
  observeControlReadiness,
  type GenerationCapacity,
} from '@gyblos/node/control-readiness';
import {
  SellerOfferSet,
  type LiveSellerOffer,
} from '@gyblos/node/seller-offer-set';
import {
  ENGINE_DONE_REASONS,
  MODEL_IDENTITIES,
} from '@gyblos/protocol/constants';
import type { Engine, EngineResult } from '@gyblos/protocol/engine';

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
const model = { name: 'synthetic', digest: 'synthetic', contextTokens: 2048 };
const FRAGMENT_MS = 1000;
const flush = async () => {
  for (let turn = 0; turn < 5; turn++)
    await new Promise((resolve) => setImmediate(resolve));
};
const after = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function world(
  t: TestContext,
  capacities: (GenerationCapacity | undefined)[],
  options: {
    checkMs: number;
    answerMs: () => number;
    stallsAfterMs?: number;
    result?: EngineResult;
    served?: () => typeof model;
  },
) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const start = Date.now();
  let checks = 0;
  const offers = capacities.map((capacity, index) => {
    const engine: Engine = {
      describe: async () => options.served?.() ?? model,
      capabilities: () => ({
        reportsUsage: true,
        logprobs: false,
        cancellable: true,
        recountable: true,
        modelIdentity: MODEL_IDENTITIES.DIGEST,
      }),
      generate: async ({ onFragment }) => {
        const answerMs = options.answerMs();
        for (let spent = 0; spent < answerMs; spent += FRAGMENT_MS) {
          await after(FRAGMENT_MS);
          if (spent < (options.stallsAfterMs ?? answerMs)) await onFragment?.();
        }
        return options.result ?? RESULT;
      },
    };
    const observation = observeControlReadiness(
      engine,
      start + OFFER_LIFETIME_MS,
      Date.now,
      {
        model,
        check: async (signal) => {
          checks++;
          await Promise.race([
            after(options.checkMs),
            new Promise((_resolve, reject) =>
              signal.addEventListener('abort', () => reject(signal.reason), {
                once: true,
              }),
            ),
          ]);
          return { model, offerExpiresAt: Date.now() + OFFER_LIFETIME_MS };
        },
      },
      capacity,
    );
    return {
      index,
      selection: {
        modelId: `model-${index}`,
        variant: null,
        quantization: 'q',
      },
      readiness: observation.readiness,
      reserve: observation.reserve,
      engine: observation.engine,
      observation,
    } as unknown as LiveSellerOffer;
  });
  const set = new SellerOfferSet(Date.now);
  for (const offer of offers) set.add(offer);
  set.start(async () => {});
  t.after(() => set.stop());
  return {
    set,
    offers,
    checks: () => checks,
    seconds: () => (Date.now() - start) / 1000,
    async pass(ms: number) {
      t.mock.timers.tick(ms);
      await flush();
    },
  };
}
const ask = (offer: LiveSellerOffer) => {
  const hold = offer.reserve();
  if (!hold) return undefined;
  return hold.engine
    .generate({ prompt: 'x', maxTokens: 1 })
    .finally(() => hold.release());
};
void test('a seller with a limit of 1 stays listed during one 3-minute answer', async (t) => {
  const slots = new GenerationSlots(1);
  const w = world(t, [{ perOffer: 1, slots }], {
    checkMs: 3000,
    answerMs: () => 180_000,
  });
  while (w.seconds() < 110) await w.pass(1000);
  void ask(w.offers[0]!);
  const off: number[] = [];
  while (w.seconds() < 330) {
    await w.pass(1000);
    if (!w.set.listed().length) off.push(w.seconds());
  }
  t.diagnostic(`unlisted seconds: ${off.length} (${off[0]}..${off.at(-1)})`);
  assert.equal(off.length, 0);
});

for (const limit of [1, 2])
  void test(`a seller with a limit of ${limit} stays listed under steady 37 s answers`, async (t) => {
    const slots = new GenerationSlots(limit);
    const w = world(t, [{ perOffer: limit, slots }], {
      checkMs: 3000,
      answerMs: () => 37_000,
    });
    let off = 0;
    let spells = 0;
    let was = true;
    const running = new Set<unknown>();
    while (w.seconds() < 1800) {
      while (running.size < limit) {
        const answer = ask(w.offers[0]!);
        if (!answer) break;
        running.add(answer);
        void answer.finally(() => running.delete(answer)).catch(() => {});
      }
      await w.pass(1000);
      const listed = w.set.listed().length > 0;
      if (!listed) off++;
      if (was && !listed) spells++;
      was = listed;
    }
    t.diagnostic(
      `limit ${limit}: unlisted ${off} s of 1800 s in ${spells} spells`,
    );
    assert.equal(off, 0);
  });

void test('an engine that only gives empty answers leaves the list', async (t) => {
  const slots = new GenerationSlots(1);
  const w = world(t, [{ perOffer: 1, slots }], {
    checkMs: 3000,
    answerMs: () => 1000,
    stallsAfterMs: 0,
    result: { ...RESULT, text: '' },
  });
  let listed = true;
  while (w.seconds() < 1800 && listed) {
    if (!slots.full) void ask(w.offers[0]!)?.catch(() => {});
    await w.pass(1000);
    listed = w.set.listed().length > 0;
  }
  assert.equal(listed, false);
});

void test('two 5-minute agent answers keep a seller with a limit of 2 listed', async (t) => {
  const slots = new GenerationSlots(2);
  const w = world(t, [{ perOffer: 2, slots }], {
    checkMs: 3000,
    answerMs: () => 300_000,
  });
  while (w.seconds() < 110) await w.pass(1000);
  void ask(w.offers[0]!);
  void ask(w.offers[0]!);
  let off = 0;
  while (w.seconds() < 420) {
    await w.pass(1000);
    if (!w.set.listed().length) off++;
  }
  t.diagnostic(`unlisted seconds: ${off}`);
  assert.equal(off, 0);
});
for (const [name, build] of [
  [
    'limit 1',
    () => {
      const slots = new GenerationSlots(1);
      return () => ({ perOffer: 1, slots });
    },
  ],
  [
    'one slot per offer',
    () => () => ({ perOffer: 1, slots: new GenerationSlots(1) }),
  ],
] as const)
  void test(`an idle seller of 3 offers takes a request while its checks run (${name})`, async (t) => {
    const capacity = build();
    const w = world(
      t,
      Array.from({ length: 3 }, () => capacity()),
      { checkMs: 5_000, answerMs: () => 1000 },
    );
    let refused = 0;
    let listedButRefused = 0;
    while (w.seconds() < 1800) {
      await w.pass(1000);
      const { busy, validUntil } = w.offers[0]!.readiness();
      if (busy || validUntil <= Date.now()) {
        refused++;
        if (w.set.listed().includes(w.offers[0]!)) listedButRefused++;
      }
    }
    t.diagnostic(
      `${name}: refuses offer 1 in ${refused} s, listed in ${listedButRefused} of them`,
    );
    assert.equal(refused, 0);
  });

void test('an engine that stops in the middle of an answer leaves the list four minutes after its last sign of work', async (t) => {
  const slots = new GenerationSlots(1);
  const w = world(t, [{ perOffer: 1, slots }], {
    checkMs: 3000,
    answerMs: () => 900_000,
    stallsAfterMs: 200_000,
  });
  while (w.seconds() < 110) await w.pass(1000);
  void ask(w.offers[0]!);
  let last = 0;
  while (w.seconds() < 700) {
    await w.pass(1000);
    if (w.set.listed().length) last = w.seconds();
  }
  assert.ok(last > 310, `left at ${last}`);
  assert.ok(last <= 310 + OFFER_LIFETIME_MS / 1000, `left at ${last}`);
});

void test('an engine that serves another model during a long answer leaves the list', async (t) => {
  const slots = new GenerationSlots(1);
  const w = world(t, [{ perOffer: 1, slots }], {
    checkMs: 3000,
    answerMs: () => 300_000,
    served: () => (w.seconds() < 200 ? model : { ...model, digest: 'other' }),
  });
  while (w.seconds() < 110) await w.pass(1000);
  void ask(w.offers[0]!);
  while (w.seconds() < 200) await w.pass(1000);
  assert.equal(w.set.listed().length, 1);
  while (w.seconds() < 400) await w.pass(1000);
  assert.equal(w.set.listed().length, 0);
});
