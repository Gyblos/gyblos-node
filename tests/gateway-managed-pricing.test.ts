import assert from 'node:assert/strict';
import { test } from 'node:test';

import { defaultChatApi } from '@gyblos/buyer/chat-api';
import type { ChatResult } from '@gyblos/buyer/free-sse';
import { approvedPayment } from '@gyblos/buyer/paid-stop';
import { parseJson, record } from '@gyblos/gateway/contract';
import {
  approvalFor,
  channelCost,
  grossPrices,
  priceFor,
  ratesFor,
  type ManagedPrice,
} from '@gyblos/gateway/managed-pricing';
import {
  ENGINE_DONE_REASONS,
  OFFER_PRICING_KINDS,
} from '@gyblos/protocol/constants';

const price: ManagedPrice = {
  inputAtomicPerMtok: '60000',
  outputAtomicPerMtok: '600000',
  maxInputTokens: 4096,
  maxOutputTokens: 1024,
};
const counts = { input: 25, output: 128 };
const session = {
  approvedAtomic: '82',
  cumulativeAtomic: '187',
  depositAtomic: '1000000',
};
const payment = {
  verdict: 'approved',
  expectedAtomic: '82',
  maxAtomic: '895',
  recorded: true,
  chargedAtomic: null,
  sellerAtomic: null,
  feeAtomic: null,
  refundedAtomic: null,
  session,
};
const metering = {
  prompt_tokens: 25,
  completion_tokens: 128,
  total_tokens: 153,
};
const complete = {
  object: 'chat.completion',
  choices: [
    {
      index: 0,
      message: { role: 'assistant', content: 'ok' },
      finish_reason: 'stop',
    },
  ],
  usage: metering,
  gyblos_execution: 'paid',
  gyblos_payment: payment,
};

void test('managed prices round weighted usage once and never compound the channel fee', () => {
  assert.deepEqual(ratesFor(price), {
    inputMicrosPerMillion: 63493,
    outputMicrosPerMillion: 634921,
    maxChargeMicros: 911,
  });
  assert.deepEqual(grossPrices(price), {
    inputAtomicPerMtok: '62400',
    outputAtomicPerMtok: '624000',
  });
  assert.equal(priceFor(price, counts), 83);
  assert.equal(channelCost(price, counts), 82n);
  assert.equal(priceFor(price, { input: 1, output: 1 }), 1);
  const tiny = { ...price, inputAtomicPerMtok: '1', outputAtomicPerMtok: '1' };
  assert.equal(channelCost(tiny, { input: 1, output: 1 }), 1n);
  const example = {
    ...price,
    inputAtomicPerMtok: '94500000',
    outputAtomicPerMtok: '0',
  };
  assert.equal(priceFor(example, { input: 1000, output: 1 }), 100000);
  assert.equal(channelCost(example, { input: 1000, output: 1 }), 98280n);
});

void test('managed pricing keeps whole micro-units above floating-point intermediate precision', () => {
  const high: ManagedPrice = {
    inputAtomicPerMtok: '8000000000000000',
    outputAtomicPerMtok: '8500000000000000',
    maxInputTokens: 435521,
    maxOutputTokens: 507892,
  };
  assert.equal(ratesFor(high).maxChargeMicros, 8255291005291006);
  assert.equal(
    channelCost(high, { input: 435521, output: 507892 }),
    8113300000000000n,
  );
  const odd: ManagedPrice = {
    inputAtomicPerMtok: '60001',
    outputAtomicPerMtok: '60003',
    maxInputTokens: 810001,
    maxOutputTokens: 555005,
  };
  assert.equal(ratesFor(odd).maxChargeMicros, 86670);
  assert.equal(channelCost(odd, { input: 810001, output: 555005 }), 85181n);
  const overflow = {
    ...high,
    maxInputTokens: 1_000_000,
    maxOutputTokens: 1_000_000,
  };
  assert.throws(() =>
    priceFor(overflow, { input: 1_000_000, output: 1_000_000 }),
  );
});

void test('managed pricing rejects free rates, noncanonical amounts and unsafe or out-of-range inputs', () => {
  for (const bad of [
    { inputAtomicPerMtok: '060000' },
    { outputAtomicPerMtok: '-3' },
    { outputAtomicPerMtok: '0', inputAtomicPerMtok: '0' },
    { inputAtomicPerMtok: '18446744073709551616' },
    { outputAtomicPerMtok: '9007199254740991' },
    { maxInputTokens: NaN },
    { maxOutputTokens: 1.2 },
    { maxInputTokens: 0 },
    { maxOutputTokens: 0 },
    { maxInputTokens: 10_000_001 },
  ])
    assert.throws(() => ratesFor({ ...price, ...bad }));
  for (const bad of [
    { input: -1 },
    { input: 4097 },
    { input: Infinity },
    { output: 1025 },
    { output: 0.5 },
    { output: -1 },
    { input: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    assert.throws(() => priceFor(price, { ...counts, ...bad }));
    assert.throws(() => channelCost(price, { ...counts, ...bad }));
  }
});

void test('managed JSON and SSE terminal frames use only the approved delta of a reused channel', () => {
  const expected = { ...counts, ...session, costMicros: 83 };
  assert.deepEqual(approvalFor(complete, price, 128), expected);
  const stream = {
    ...complete,
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
    usage: { ...metering, completion_tokens_details: { reasoning_tokens: 32 } },
    gyblos_payment: {
      ...payment,
      session: {
        ...session,
        continuation: {
          depositAtomic: session.depositAtomic,
          sellerNodeId: 'a'.repeat(64),
        },
      },
    },
  };
  assert.deepEqual(approvalFor(stream, price, 128), expected);
});

void test('the actual paid buyer renders compatible chat completions and terminal stream frames', () => {
  const answer: ChatResult = {
    text: 'ok',
    finishReason: ENGINE_DONE_REASONS.STOP,
    execution: OFFER_PRICING_KINDS.PAID,
    payment: approvedPayment(payment.maxAtomic, session),
    usage: {
      inputTokens: counts.input,
      outputTokens: counts.output,
      reasoningTokens: 5,
    },
  };
  const completion = defaultChatApi.completion('qwen', answer);
  const raw = defaultChatApi.stream('qwen', false).close(answer);
  const terminal = parseJson(raw.split('\n')[0]?.slice('data: '.length) ?? '');
  for (const frame of [completion, terminal]) {
    assert.ok(record(frame));
    assert.deepEqual(approvalFor(frame, price, 128), {
      ...counts,
      ...session,
      costMicros: 83,
    });
  }
});

void test('an approved empty answer has zero retail and channel cost even with input tokens', () => {
  const emptyUsage = {
    prompt_tokens: 25,
    completion_tokens: 0,
    total_tokens: 25,
  };
  const empty = {
    ...complete,
    usage: emptyUsage,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: '' },
        finish_reason: 'length',
      },
    ],
    gyblos_payment: {
      ...payment,
      expectedAtomic: '0',
      session: { ...session, approvedAtomic: '0' },
    },
  };
  assert.equal(channelCost(price, { input: 25, output: 0 }), 0n);
  assert.equal(approvalFor(empty, price, 128).costMicros, 0);
  assert.throws(() =>
    approvalFor({ ...complete, usage: emptyUsage }, price, 128),
  );
});

void test('ambiguous, inconsistent or unapproved completions cannot debit an account', () => {
  const frame = (change: Record<string, unknown>) =>
    approvalFor({ ...complete, ...change }, price, 128);
  for (const change of [
    { error: {} },
    { gyblos_execution: 'free' },
    { gyblos_execution: undefined },
    { gyblos_payment: null },
    { gyblos_uncharged: true },
    { gyblos_never_sent: true },
    { choices: [{ finish_reason: 'cancelled' }] },
    { choices: [{ finish_reason: 'stop' }, { finish_reason: 'stop' }] },
    { usage: undefined },
    { choices: [] },
    { choices: [{ finish_reason: null }] },
    { usage: { ...metering, total_tokens: 156 } },
    { usage: { ...metering, prompt_tokens: 25.1 } },
    { usage: { ...metering, prompt_tokens: 0, total_tokens: 128 } },
    { usage: { ...metering, prompt_tokens: 4097, total_tokens: 4225 } },
    {
      usage: {
        ...metering,
        completion_tokens_details: { reasoning_tokens: 129 },
      },
    },
    {
      usage: {
        ...metering,
        completion_tokens_details: { reasoning_tokens: -1 },
      },
    },
    {
      usage: {
        ...metering,
        completion_tokens_details: { reasoning_tokens: 1.1 },
      },
    },
    { usage: { ...metering, completion_tokens_details: null } },
  ])
    assert.throws(() => frame(change));
  for (const cap of [0, 127, 128.1, 1025, NaN])
    assert.throws(() => approvalFor(complete, price, cap));
  for (const change of [
    { verdict: 'settled' },
    { recorded: false },
    { chargedAtomic: '82' },
    { refundedAtomic: '0' },
    { feeAtomic: '0' },
    { sellerAtomic: '82' },
    { expectedAtomic: '81' },
    { maxAtomic: '81' },
    { maxAtomic: '0895' },
    { session: undefined },
    { transaction: 'untrusted' },
    { expectedAtomic: '81', session: { ...session, approvedAtomic: '81' } },
    { expectedAtomic: '83', session: { ...session, approvedAtomic: '83' } },
    { session: { ...session, approvedAtomic: '81' } },
    { session: { ...session, cumulativeAtomic: '81' } },
    { session: { ...session, depositAtomic: '999' } },
    { maxAtomic: '1000001' },
    { session: { ...session, cumulativeAtomic: '1000001' } },
    {
      session: {
        ...session,
        continuation: { sellerNodeId: 'a'.repeat(64), depositAtomic: '1' },
      },
    },
    { session: { ...session, other: 'unknown' } },
  ])
    assert.throws(() => frame({ gyblos_payment: { ...payment, ...change } }));
});
