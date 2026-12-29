import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { recountedMeter } from '@gyblos/node/free-meter';
import type { BatchChannelResult } from '@gyblos/protocol/batch-channel';
import {
  CACHE_USAGE_OPTION,
  ENGINE_DONE_REASONS,
} from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import {
  createSessionBlockVerifier,
  decodeSessionBlock,
  encodeSessionBlock,
  parseSessionBlock,
  sealSessionCheckpoint,
  SESSION_BLOCK_KINDS,
  sessionBlockDigest,
} from '@gyblos/protocol/session-blocks';

import {
  BLOCK_TEXT,
  blockProduct,
  blockTestMeter,
} from './support/batch-block-product';
import { blockTransportFixture } from './support/batch-block-transport';
import { binding, block } from './support/session-blocks';

const usage = { ...block.usage, cachedInputTokens: 1 };
const final = {
  ...block,
  usage,
  terminal: { text: block.text, usage, finishReason: ENGINE_DONE_REASONS.STOP },
  salt: 'ab'.repeat(32),
};

void test('a sealed checkpoint binds the cache count into its canonical digest and reveal', async () => {
  const digest =
    '05dd1f55c024fdcb4fe158bccdc49003f43ef2dd9100c6bdd83c73682decd4c1';
  assert.equal(await sessionBlockDigest(final), digest);
  assert.deepEqual(decodeSessionBlock(encodeSessionBlock(final)), final);
  const sealed = await sealSessionCheckpoint(final);
  assert.equal(sealed.blockDigest, digest);
  assert.deepEqual(sealed.usage, usage);
  assert.deepEqual(decodeSessionBlock(encodeSessionBlock(sealed)), sealed);
  for (const cachedInputTokens of [-1, 1.5, 3, '1', null, undefined])
    assert.throws(() =>
      parseSessionBlock({ ...sealed, usage: { ...usage, cachedInputTokens } }),
    );
  assert.throws(() => parseSessionBlock({ ...block, usage }));
  assert.throws(() => parseSessionBlock({ ...final, usage: block.usage }));
  assert.throws(() =>
    parseSessionBlock({
      ...final,
      terminal: { ...final.terminal, usage: block.usage },
    }),
  );
});

function verifierWithMissingCount(onReveal: boolean) {
  const unpriced = async () => ({
    ...block.usage,
    chargedAtomic: block.bill.chargedAtomic,
  });
  return createSessionBlockVerifier({
    binding,
    request: block.bill,
    baseAtomic: '5',
    depositAtomic: '25',
    maxTokens: 10,
    blockTargetTokens: 4,
    claim: onReveal
      ? async () => ({ ...usage, chargedAtomic: block.bill.chargedAtomic })
      : unpriced,
    verify: unpriced,
  });
}

void test('a verifier that omitted the cache count refuses the claim even at an equal total', async () => {
  const verifier = verifierWithMissingCount(false);
  await assert.rejects(
    verifier.acceptSealed(await sealSessionCheckpoint(final)),
    { code: SESSION_CODES.BINDING },
  );
});

void test('a recount without the agreed cache count rejects the reveal even at an equal total', async () => {
  const verifier = verifierWithMissingCount(true);
  const sealed = await sealSessionCheckpoint(final);
  await verifier.acceptSealed(sealed);
  verifier.acknowledge({
    ...binding,
    kind: SESSION_BLOCK_KINDS.ACK,
    blockDigest: sealed.blockDigest,
    cumulativeAtomic: sealed.bill.cumulativeAtomic,
  });
  await assert.rejects(verifier.reveal(final), {
    code: SESSION_CODES.UNVERIFIED,
  });
});

void test('an unsolicited zero cache count is refused before approving a sealed block', async (t) => {
  const f = await blockTransportFixture(t, 1);
  f.mutate((value) => {
    assert.ok(value.terminal);
    const usage = { ...value.usage, cachedInputTokens: 0 };
    return { ...value, usage, terminal: { ...value.terminal, usage } };
  });
  await assert.rejects(f.execute(), { code: SESSION_CODES.BINDING });
  assert.deepEqual(f.events, []);
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '0');
});

const options = [CACHE_USAGE_OPTION];
const prices = {
  inputAtomicPerMtok: '8000000',
  outputAtomicPerMtok: '8000000',
};

for (const [cachedInputTokens, rate, expected] of [
  [1, '1000000', ['18', '42', '73']],
  [2, '1000000', ['18', '42', '66']],
  [0, '1000000', ['18', '42', '80']],
  [undefined, '1000000', ['18', '42', '80']],
  [2, '0', ['16', '40', '64']],
] as const) {
  void test(`blocks approve the lower bound then the sealed cost for ${String(cachedInputTokens)} cached tokens at ${rate}`, async (t) => {
    const f = await blockProduct();
    t.after(f.close);
    const charges: string[] = [];
    const approve = f.f.buyer.approveBlock.bind(f.f.buyer);
    t.mock.method(
      f.f.buyer,
      'approveBlock',
      async (...args: Parameters<typeof approve>) => {
        const [intent] = args;
        assert.equal(Object.hasOwn(intent.usage, 'cachedInputTokens'), false);
        charges.push(intent.bill.chargedAtomic);
        return approve(...args);
      },
    );
    f.offers.generate(async (input) => {
      for (const text of BLOCK_TEXT) await input.onText?.(text);
      return {
        text: BLOCK_TEXT,
        finishReason: ENGINE_DONE_REASONS.STOP,
        usage: {
          inputTokens: 2,
          outputTokens: BLOCK_TEXT.length,
          ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
          totalDurationNs: 0,
          loadDurationNs: 0,
          inputDurationNs: 0,
          outputDurationNs: 0,
        },
      };
    });
    const result = await f.buyer.execute(
      await f.offers.quote(1, {
        prices: { ...prices, cachedInputAtomicPerMtok: rate },
        options,
      }),
      f.offers.input,
    );
    assert.equal(result.usage.cachedInputTokens, cachedInputTokens);
    assert.deepEqual(charges, expected);
    assert.equal(f.f.buyer.snapshot().cumulativeAtomic, expected[2]);
    assert.equal(f.f.seller().snapshot().cumulativeAtomic, expected[2]);
    assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
    assert.equal(f.offers.generations(), 1);
  });
}

for (const [negotiated, reads] of [
  [true, 1],
  [false, 1],
  [false, 0],
] as const) {
  void test(`${reads} sealed cache reads keep the input price without a cache rate (negotiated: ${negotiated})`, async (t) => {
    const f = await blockProduct();
    t.after(f.close);
    f.offers.generate(async (input) => {
      for (const text of BLOCK_TEXT) await input.onText?.(text);
      input.onCachedInput?.(reads);
      return {
        text: BLOCK_TEXT,
        finishReason: ENGINE_DONE_REASONS.STOP,
        usage: {
          inputTokens: 2,
          outputTokens: BLOCK_TEXT.length,
          totalDurationNs: 0,
          loadDurationNs: 0,
          inputDurationNs: 0,
          outputDurationNs: 0,
        },
      };
    });
    const result = await f.buyer.execute(
      await f.offers.quote(1, negotiated ? { options } : {}),
      f.offers.input,
    );
    assert.deepEqual(result.usage, {
      inputTokens: 2,
      outputTokens: BLOCK_TEXT.length,
      ...(negotiated && { cachedInputTokens: reads }),
    });
    for (const side of [f.f.buyer, f.f.seller()])
      assert.equal(side.snapshot().cumulativeAtomic, '80');
  });
}
for (const [cachedInputAtomicPerMtok, outputAtomicPerMtok, charged] of [
  ['1000000', '8000000', '18'],
  ['0', '0', '0'],
] as const) {
  void test(`an engine failure before sealing settles only the ${charged} atom verified prefix`, async (t) => {
    const f = await blockProduct();
    t.after(f.close);
    f.offers.generate(async (input) => {
      await input.onText?.('aa ');
      throw new Error('Synthetic interruption');
    });
    const quote = await f.offers.quote(1, {
      options,
      prices: { ...prices, cachedInputAtomicPerMtok, outputAtomicPerMtok },
    });
    await assert.rejects(f.buyer.execute(quote, f.offers.input), {
      code: PAID_EXECUTION_CODES.ENGINE,
    });
    await f.buyer.settled();
    await f.wire.settled();
    assert.equal(await f.buyer.recoverApproval(), true);
    assert.equal((await f.buyer.reconcile())?.chargedAtomic, charged);
    assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
    assert.equal(f.offers.generations(), 1);
  });
}

const LONG_INPUT = 9_000;
const LONG_TEXT = 'aa bb cc dd ee ff gg hh ii jj';
const SHOWN = 24;

async function cutAnswer(
  t: TestContext,
  {
    blocks,
    rate,
    reads,
    stopAt,
    bill,
  }: {
    blocks: boolean;
    rate?: string;
    reads?: number;
    stopAt?: number;
    bill?: (result: BatchChannelResult) => void;
  },
) {
  const halt = new AbortController();
  const meter = {
    ...blockTestMeter,
    input: () => LONG_INPUT,
    chat: () => LONG_INPUT,
  };
  const f = await blockProduct({
    blocks,
    meter,
    depositAtomic: '100000',
    offer: ({ live }) => {
      live.meter = recountedMeter(meter);
    },
    stopping: () => ({ halt: halt.signal, cut() {} }),
  });
  t.after(f.close);
  if (bill) {
    const exchange = f.service.exchange.bind(f.service);
    f.service.exchange = async (...args) => {
      const result = await exchange(...args);
      bill(result);
      return result;
    };
  }
  f.offers.generate(async (input) => {
    if (reads !== undefined) input.onCachedInput?.(reads);
    let sent = 0;
    for (const letter of LONG_TEXT) {
      if (sent === stopAt) {
        halt.abort();
        await new Promise((_resolve, reject) => {
          input.signal?.addEventListener('abort', () =>
            reject(new Error('Synthetic stop')),
          );
        });
      }
      await input.onText?.(letter);
      sent++;
    }
    return {
      text: LONG_TEXT,
      finishReason: ENGINE_DONE_REASONS.STOP,
      usage: {
        inputTokens: LONG_INPUT,
        outputTokens: LONG_TEXT.length,
        totalDurationNs: 0,
        loadDurationNs: 0,
        inputDurationNs: 0,
        outputDurationNs: 0,
      },
    };
  });
  let shown = '';
  const answer = f.buyer.execute(
    await f.offers.quote(1, {
      maxAtomic: '20000',
      maxTokens: 40,
      prices: {
        inputAtomicPerMtok: '1000000',
        outputAtomicPerMtok: '4000000',
        ...(rate !== undefined && { cachedInputAtomicPerMtok: rate }),
      },
      ...(rate !== undefined && { options }),
    }),
    { ...f.offers.input, maxTokens: 40 },
    undefined,
    async (text) => {
      shown += text;
      if (shown === LONG_TEXT) halt.abort();
    },
  );
  const charged = () => {
    for (const side of [f.f.buyer, f.f.seller()])
      assert.equal(side.snapshot().reservedAtomic, '0');
    const { cumulativeAtomic } = f.f.buyer.snapshot();
    assert.equal(f.f.seller().snapshot().cumulativeAtomic, cumulativeAtomic);
    return Number(cumulativeAtomic);
  };
  return { f, answer, charged };
}

for (const blocks of [true, false]) {
  const mode = blocks ? 'block' : 'whole-answer';
  void test(`stopping a discounted ${mode} answer never costs more than finishing it`, async (t) => {
    const finished = await cutAnswer(t, {
      blocks,
      rate: '100000',
      reads: 8_900,
    });
    assert.equal((await finished.answer).text, LONG_TEXT);
    assert.equal(finished.charged(), 1_106);
    const stopped = await cutAnswer(t, {
      blocks,
      rate: '100000',
      stopAt: SHOWN,
    });
    const { text, usage } = await stopped.answer;
    assert.ok(text && LONG_TEXT.startsWith(text) && text !== LONG_TEXT);
    assert.equal(usage.cachedInputTokens, LONG_INPUT);
    assert.equal(stopped.charged(), 900 + 4 * usage.outputTokens);
    assert.ok(stopped.charged() < finished.charged());
  });

  void test(`a stopped ${mode} answer uses the reads its engine had measured`, async (t) => {
    for (const [reads, input] of [
      [8_900, 990],
      [0, 9_000],
    ] as const) {
      const { answer, charged } = await cutAnswer(t, {
        blocks,
        rate: '100000',
        reads,
        stopAt: SHOWN,
      });
      const { usage } = await answer;
      assert.equal(usage.cachedInputTokens, reads);
      assert.equal(charged(), input + 4 * usage.outputTokens);
    }
  });

  void test(`a stopped ${mode} answer without a cache rate claims no reads`, async (t) => {
    const { answer, charged } = await cutAnswer(t, { blocks, stopAt: SHOWN });
    const { usage } = await answer;
    assert.equal(Object.hasOwn(usage, 'cachedInputTokens'), false);
    assert.equal(charged(), 9_000 + 4 * usage.outputTokens);
  });

  void test(`stopping a ${mode} answer after its whole text keeps the regular rate`, async (t) => {
    const { answer, charged } = await cutAnswer(t, { blocks, rate: '100000' });
    const { text, usage } = await answer;
    assert.equal(text, LONG_TEXT);
    assert.equal(Object.hasOwn(usage, 'cachedInputTokens'), false);
    assert.equal(charged(), 9_116);
  });
}

void test('a seller cannot charge a stopped answer more than its signed reads are worth', async (t) => {
  for (const change of [
    (result: BatchChannelResult) => {
      if ('value' in result) delete result.value.usage.cachedInputTokens;
    },
    (result: BatchChannelResult) => {
      if ('value' in result)
        Object.assign(result.bill, {
          chargedAtomic: '9096',
          cumulativeAtomic: '9096',
        });
    },
  ]) {
    const { f, answer } = await cutAnswer(t, {
      blocks: false,
      rate: '100000',
      stopAt: SHOWN,
      bill: change,
    });
    await assert.rejects(answer, { code: SESSION_CODES.UNVERIFIED });
    assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '0');
    assert.equal(f.f.seller().snapshot().cumulativeAtomic, '0');
  }
});
