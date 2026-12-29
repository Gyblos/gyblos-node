import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { DECLARED_METER, recountedMeter } from '@gyblos/node/free-meter';
import type { BatchChannelResult } from '@gyblos/protocol/batch-channel';
import {
  CACHE_USAGE_OPTION,
  ENGINE_DONE_REASONS,
  FREE_CREDIT,
} from '@gyblos/protocol/constants';
import { parseFreeCreditReportPayload } from '@gyblos/protocol/free-credit';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { blockProduct, blockTestMeter } from './support/batch-block-product';
import { welcomeFixture } from './support/welcome-spending';

const options = [CACHE_USAGE_OPTION];
const LONG_INPUT = 9_000;
const LONG_TEXT = 'aa bb cc dd ee ff gg hh ii jj';
const SHOWN = 24;

async function cutAnswer(
  t: TestContext,
  {
    blocks,
    rate,
    reads,
    early,
    stopAt,
    bill,
  }: {
    blocks: boolean;
    rate?: string;
    reads?: number;
    early?: boolean;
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
    if (early) input.onRunningUsage?.({ cachedInputTokens: reads });
    else if (reads !== undefined) input.onCachedInput?.(reads);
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
    for (const [reads, input, early] of [
      [8_900, 990, false],
      [8_900, 990, true],
      [0, 9_000, false],
    ] as const) {
      const { answer, charged } = await cutAnswer(t, {
        blocks,
        rate: '100000',
        reads,
        early,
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

for (const price of ['0', undefined])
  void test(`a cut credit answer never costs more than the finished one at ${price ?? 'the regular'} cache rate`, async (t) => {
    const spend = async (cut: boolean) => {
      const f = await welcomeFixture(false, false, false, undefined, { price });
      t.after(() => f.credit.sqlite.raw.close());
      const generate = f.live.engine.generate;
      f.live.engine.generate = async (input) => {
        const answer = await generate(input);
        await input.onText?.(answer.text);
        if (cut) throw new Error('synthetic disconnect');
        const { inputTokens } = answer.usage;
        return {
          ...answer,
          usage: { ...answer.usage, cachedInputTokens: inputTokens },
        };
      };
      const response = await f
        .serve()
        .stream(
          f.request,
          f.peer,
          new AbortController().signal,
          async () => {},
        );
      assert.equal(Boolean(response.error), cut);
      const [row] = f.credit.dump('credit_reservations');
      return Number(row?.actual_usd_micros);
    };
    const finished = await spend(false);
    const cut = await spend(true);
    assert.ok(cut > 0);
    assert.ok(cut <= finished, `${cut} is above ${finished}`);
  });

void test('a cut credit answer reports no more reads than its reported input', async (t) => {
  const f = await welcomeFixture(false, false, false, undefined, {
    price: '0',
  });
  t.after(() => f.credit.sqlite.raw.close());
  f.live.meter = DECLARED_METER;
  const requests = t.mock.method(f.credit, 'post');
  f.live.engine.generate = async (input) => {
    input.onRunningUsage?.({ inputTokens: 1_000 });
    await input.onText?.('ok');
    throw new Error('synthetic disconnect');
  };
  await f
    .serve()
    .stream(f.request, f.peer, new AbortController().signal, async () => {});
  const report = requests.mock.calls.find(
    (call) => call.arguments[0] === FREE_CREDIT.reportPath,
  )?.arguments[1];
  const { inputTokens, cachedInputTokens } = parseFreeCreditReportPayload(
    Object.fromEntries(
      Object.entries(report ?? {}).filter(([key]) => key !== 'sellerSignature'),
    ),
  );
  assert.ok(inputTokens > 1);
  assert.equal(cachedInputTokens, inputTokens);
});
