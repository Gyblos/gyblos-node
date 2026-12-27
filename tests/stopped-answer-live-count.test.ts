import assert from 'node:assert/strict';
import { test } from 'node:test';

import { chargeV2 } from '@gyblos/core/pricing-v2';
import { createDeclaredEstimate } from '@gyblos/node/declared-estimate';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import { runningUsage, stoppedResult } from '@gyblos/node/stopped-generation';
import {
  CONTROL_METERING_MODES,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';

import answers from './fixtures/dense-answers.json' with { type: 'json' };
import { blockProduct } from './support/batch-block-product';
import {
  DECLARED,
  PRICES,
  useDeclaredModel,
} from './support/batch-declared-seller';
import { INTRO } from './support/two-call-stream';

const TEXT = 6;
const COUNTS = [
  ['only the text', TEXT],
  ['a short call it still holds', TEXT + 14],
  ['a long call it still holds', TEXT + 134],
] as const;

for (const [counted, tokens] of COUNTS) {
  void test(`a stopped answer is billed for its text when the live count has ${counted}`, async (t) => {
    const halt = new AbortController();
    const f = await blockProduct({
      blocks: false,
      declared: true,
      depositAtomic: '100000',
      stopping: () => ({ halt: halt.signal, cut: () => {} }),
      offer(offers) {
        offers.live.meter = DECLARED_METER;
        offers.live.meteringMode = CONTROL_METERING_MODES.DECLARED;
        useDeclaredModel(offers);
        Object.assign(offers.live.offer, { prices: PRICES });
      },
    });
    t.after(f.close);
    f.offers.generate(async (input) => {
      input.onRunningUsage?.({ inputTokens: 40 });
      await input.onText?.(INTRO);
      input.onRunningUsage?.({ outputTokens: tokens });
      halt.abort();
      return new Promise<never>((_resolve, reject) => {
        input.signal?.addEventListener('abort', () => reject(new Error()), {
          once: true,
        });
      });
    });
    const { text, usage } = await f.buyer.execute(
      await f.offers.quote(1, DECLARED),
      { messages: f.offers.input.messages, maxTokens: 100 },
      undefined,
      async () => {},
    );
    assert.equal(text, INTRO);
    assert.deepEqual(usage, { inputTokens: 40, outputTokens: TEXT });
    const paid = String(chargeV2({ input: 40, output: TEXT }, PRICES));
    for (const side of [f.f.buyer, f.f.seller()])
      assert.equal(side.snapshot().cumulativeAtomic, paid);
  });

  void test(`stopped reasoning is billed for its text when the live count has ${counted}`, () => {
    const delivered = { text: '', reasoning: INTRO };
    const running = runningUsage(() => delivered);
    running.onRunningUsage({ inputTokens: 40, outputTokens: tokens });
    const { usage } = stoppedResult(
      { meter: DECLARED_METER, estimate: createDeclaredEstimate() },
      {
        messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hello' }],
        maxTokens: 100,
      },
      40,
      delivered,
      running,
    );
    assert.equal(usage.outputTokens, TEXT);
  });
}

for (const { kind, text, tokens } of answers)
  void test(`a call held behind the last piece of ${kind} adds nothing to a stopped answer`, () => {
    const pieces = text.match(/[^]{1,8}/gu) ?? [];
    for (const count of Object.values(tokens)) {
      let delivered = '';
      const running = runningUsage(() => ({ text: delivered }));
      for (const [index, piece] of pieces.entries()) {
        delivered += piece;
        const received = Math.ceil((count * (index + 1)) / pieces.length);
        const held = index === pieces.length - 1 ? 134 : 0;
        running.onRunningUsage({ outputTokens: received + held });
      }
      const { usage } = stoppedResult(
        { meter: DECLARED_METER, estimate: createDeclaredEstimate() },
        {
          messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hello' }],
          maxTokens: 10_000,
        },
        40,
        { text: delivered },
        running,
      );
      const lastPiece = Buffer.byteLength(pieces.at(-1) ?? '');
      assert.ok(usage.outputTokens <= count + lastPiece);
      assert.ok(usage.outputTokens >= 0.95 * count - lastPiece);
    }
  });
