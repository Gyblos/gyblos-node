import assert from 'node:assert/strict';
import test from 'node:test';

import { FREE_BUYER_CODES } from '@gyblos/buyer/constants';
import type { SessionState } from '@gyblos/buyer/session-manager';
import { prepareWinner } from '@gyblos/buyer/session-prepare';
import { RetiredSellerChannel } from '@gyblos/buyer/session-retirement';
import { CONTROL_METERING_MODES, MODEL_IDS } from '@gyblos/protocol/constants';
import type { InferenceOfferV2 } from '@gyblos/protocol/control-types';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';

import { batchConversation } from './support/batch-conversation';

async function preparing(
  t: { after(run: () => Promise<void>): void },
  check: () => Promise<unknown> = async () => false,
  patch: Partial<InferenceOfferV2> = {},
) {
  const f = await batchConversation();
  t.after(f.close);
  const quote = await f.quote(1, patch);
  const calls: string[] = [];
  const models: Array<string | undefined> = [];
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const manager: Parameters<typeof prepareWinner>[0] = {
    checkChannel: async () => {
      calls.push('check');
      return check();
    },
    prepareChoice: async (_expiresAt, _signal, model) => {
      calls.push('meter');
      models.push(model);
    },
    prepare: async () => {
      calls.push('prepare');
      return true;
    },
  };
  const run = (maxAtomic = '1000', checkSession?: () => Promise<boolean>) =>
    prepareWinner(
      manager,
      state,
      { nodeId: quote.offer.nodeId, quote },
      maxAtomic,
      new AbortController().signal,
      checkSession,
    );
  return { quote, calls, models, state, run };
}

void test('a preparation passes the same channel check as a question before it deposits', async (t) => {
  const { quote, calls, models, run } = await preparing(t);
  assert.equal(await run(), true);
  assert.deepEqual(calls, ['check', 'meter', 'prepare']);
  assert.deepEqual(models, [quote.offer.selection.modelId]);
});

void test('a declared quote for a recountable model is never prepared', async (t) => {
  const { calls, models, run } = await preparing(t, undefined, {
    meteringMode: CONTROL_METERING_MODES.DECLARED,
    selection: {
      modelId: MODEL_IDS.QWEN3_6_35B_A3B,
      variant: null,
      quantization: null,
    },
    model: {
      name: 'synthetic-qwen36',
      digest: 'sha256:synthetic',
      contextTokens: 2048,
    },
  });
  await assert.rejects(run(), { code: PAID_EXECUTION_CODES.UNSUPPORTED });
  assert.deepEqual(calls, []);
  assert.deepEqual(models, []);
});

void test('a channel check refusal stops the preparation before any deposit', async (t) => {
  const { calls, run } = await preparing(t, async () => {
    throw new PaymentSessionError(SESSION_CODES.CLOSED);
  });
  await assert.rejects(
    run(),
    (error) =>
      error instanceof PaymentSessionError &&
      error.code === SESSION_CODES.CLOSED,
  );
  assert.deepEqual(calls, ['check']);
});

void test('a seller the buyer stopped paying is never prepared', async (t) => {
  const { quote, calls, state, run } = await preparing(t);
  state.overbilled = new Set([quote.offer.nodeId]);
  await assert.rejects(run(), RetiredSellerChannel);
  assert.deepEqual(calls, []);
});

void test('paid answers switched off prepare nothing', async (t) => {
  const { calls, run } = await preparing(t);
  await assert.rejects(
    run('0'),
    (error) =>
      error instanceof PaymentSessionError &&
      error.code === SESSION_CODES.LIMIT,
  );
  assert.deepEqual(calls, []);
});

void test('sign-out during the channel check stops preparation before any deposit', async (t) => {
  const { calls, run } = await preparing(t);
  await assert.rejects(
    run('1000', async () => false),
    { code: FREE_BUYER_CODES.CANCELLED },
  );
  assert.deepEqual(calls, ['check']);
});
