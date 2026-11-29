import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import type { EngineResult } from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import {
  batchConversation,
  CONVERSATION_INPUT,
} from './support/batch-conversation';

function result(text: string): EngineResult {
  return {
    text,
    finishReason: ENGINE_DONE_REASONS.STOP,
    usage: {
      inputTokens: 12,
      outputTokens: text.length,
      totalDurationNs: 0,
      loadDurationNs: 0,
      inputDurationNs: 0,
      outputDurationNs: 0,
    },
  };
}

async function stepped(steps: number, stepMs: number, maxTokens: number) {
  const f = await batchConversation();
  f.offers.generate(async (input) => {
    for (const text of ['o', 'k', '!'].slice(0, steps)) {
      f.rig.time(f.rig.now() + stepMs);
      await input.onText?.(text);
    }
    return result('ok!');
  });
  const quote =
    maxTokens > 128
      ? await f.quote(1, { maxTokens, maxAtomic: '1000' })
      : await f.quote(1);
  return {
    f,
    run: () =>
      f
        .buyer()
        .execute(
          quote,
          { ...CONVERSATION_INPUT, maxTokens },
          new AbortController().signal,
        ),
  };
}

void test('an active long paid generation can finish past three minutes within its own deadline', async (t) => {
  const { f, run } = await stepped(3, 62_000, 256);
  t.after(f.close);
  assert.equal((await run()).value.text, 'ok!');
});

void test('a paid generation is cut at its absolute deadline even while it keeps producing text', async (t) => {
  const long = await stepped(3, 70_000, 256);
  t.after(long.f.close);
  await assert.rejects(long.run(), { code: PAID_EXECUTION_CODES.TIMEOUT });
  const short = await stepped(3, 90_000, CONVERSATION_INPUT.maxTokens);
  t.after(short.f.close);
  await assert.rejects(short.run(), { code: PAID_EXECUTION_CODES.TIMEOUT });
});
