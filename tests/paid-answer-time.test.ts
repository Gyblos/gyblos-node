import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { generationDeadlineMs } from '@gyblos/config';
import { generationAttempt } from '@gyblos/core/engine-provider';
import { chargeV2 } from '@gyblos/core/pricing-v2';
import { answerEnding, answerPulse } from '@gyblos/node/paid-answer-time';
import {
  AGENT_REQUEST_LIMITS,
  BATCH_CHANNEL,
} from '@gyblos/protocol/batch-channel';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import type { EngineInput } from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { blockProduct } from './support/batch-block-product';
import {
  declaredSeller,
  inputFor,
  LONG,
  PRICES,
} from './support/batch-declared-seller';

const FIRST_SIGN_MS = 170_000;
const PULSE_MS = 30_000;
const PAID_MS = AGENT_REQUEST_LIMITS.maxRequestMs;
const WRITING: EngineInput = {
  messages: [{ role: 'user', content: 'Write a long file' }],
  tools: [{ name: 'write', parameters: '{"type":"object"}' }],
  maxTokens: BATCH_CHANNEL.maxOutputTokens,
  answerMs: PAID_MS,
};
const LIMITS = { maxOutputTokens: 262_144, timeoutMs: 90_000 };
const ANSWERING_MS = generationDeadlineMs(
  LIMITS.timeoutMs,
  WRITING.maxTokens,
  0,
  PAID_MS,
);

void test('an engine that shows no sign keeps the former limit, however long the answer', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { signal } = generationAttempt(WRITING, LIMITS);
  t.mock.timers.tick(FIRST_SIGN_MS - 1);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(signal.aborted, true);
});

void test('an engine that began may write a long tool call in silence for as long as its length needs', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { signal, attempt } = generationAttempt(WRITING, LIMITS);
  attempt.began?.();
  assert.equal(ANSWERING_MS, 906_000);
  t.mock.timers.tick(ANSWERING_MS - 1);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(signal.aborted, true);
});

void test('without tools or a paid limit the silence limit does not grow', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const input of [
    { ...WRITING, tools: undefined },
    { ...WRITING, answerMs: undefined },
  ]) {
    const { signal, attempt } = generationAttempt(input, LIMITS);
    attempt.began?.();
    t.mock.timers.tick(FIRST_SIGN_MS);
    assert.equal(signal.aborted, true);
  }
});

void test('a silent engine that began keeps publishing progress, never across a delivery', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let published = 0;
  let written = () => {};
  const pulse = answerPulse(() => {
    published++;
    return new Promise<void>((resolve) => {
      written = resolve;
    });
  });
  t.mock.timers.tick(PULSE_MS);
  assert.equal(published, 0);
  pulse.began();
  pulse.began();
  t.mock.timers.tick(PULSE_MS);
  assert.equal(published, 1);
  t.mock.timers.tick(PULSE_MS);
  assert.equal(published, 1);
  let delivered = false;
  const delivery = pulse.settled().then(() => {
    delivered = true;
  });
  await Promise.resolve();
  assert.equal(delivered, false);
  written();
  await delivery;
  t.mock.timers.tick(PULSE_MS);
  assert.equal(published, 2);
  written();
  await pulse.close();
  t.mock.timers.tick(PULSE_MS * 4);
  assert.equal(published, 2);
});

void test('a progress frame that cannot be written does not fail the answer by itself', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const pulse = answerPulse(async () => {
    throw new Error('closed');
  });
  pulse.began();
  t.mock.timers.tick(PULSE_MS);
  await pulse.settled();
  await pulse.close();
});

void test('the end of the paid time is told apart from a stop asked by the buyer', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stop = new AbortController();
  const ending = answerEnding(stop.signal, 60_000);
  stop.abort();
  assert.equal(ending.halt?.aborted, true);
  assert.notEqual(ending.halt?.reason?.code, PAID_EXECUTION_CODES.TIMEOUT);
  const late = answerEnding(undefined, 60_000);
  t.mock.timers.tick(60_000);
  assert.equal(late.halt?.reason?.code, PAID_EXECUTION_CODES.TIMEOUT);
});

for (const text of ['One part of it', ''])
  void test(`an answer still being written when its paid time ends ${text ? 'arrives and is paid as cut by length' : 'with nothing delivered is declined and leaves no money reserved'}`, async (t) => {
    const f = await blockProduct({
      offer: (offers) => {
        declaredSeller(1)(offers);
        offers.generate(async (request) => {
          request.onBegan?.();
          if (text) await request.onText?.(text);
          while (!request.signal?.aborted) {
            t.mock.timers.tick(PULSE_MS / 3);
            for (let turn = 0; turn < 20; turn++) await setImmediate();
          }
          return new Promise((_resolve, reject) => {
            const failed = () => reject(request.signal?.reason);
            if (request.signal?.aborted) failed();
            else request.signal?.addEventListener('abort', failed);
          });
        });
      },
      declared: true,
    });
    t.after(f.close);
    const quote = await f.offers.quote(1, LONG);
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const answer = f.buyer.execute(quote, inputFor(400)(f.offers));
    if (!text) {
      await assert.rejects(answer, { code: SESSION_CODES.REQUEST_DECLINED });
      t.mock.timers.reset();
      await f.buyer.settled();
      await f.wire.settled();
      for (const side of [f.f.buyer, f.f.seller()]) {
        assert.equal(side.snapshot().cumulativeAtomic, '0');
        assert.equal(side.snapshot().reservedAtomic, '0');
      }
      declaredSeller(1)(f.offers);
      await f.buyer.execute(
        await f.offers.quote(2, LONG),
        inputFor(400)(f.offers),
      );
      assert.notEqual(f.f.buyer.snapshot().cumulativeAtomic, '0');
      return;
    }
    const { value } = { value: await answer };
    assert.equal(value.text, text);
    assert.equal(value.finishReason, ENGINE_DONE_REASONS.LENGTH);
    const { outputTokens, inputTokens } = value.usage;
    assert.ok(outputTokens >= 1);
    assert.equal(
      f.f.buyer.snapshot().cumulativeAtomic,
      String(chargeV2({ input: inputTokens, output: outputTokens }, PRICES)),
    );
  });
