import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PROMPT_READING, TRANSPORT_TIMEOUTS } from '@gyblos/config';
import { SELLER_LONG_REQUESTS } from '@gyblos/config/batch-session';
import { parseNodeConfig } from '@gyblos/node/node-config';
import { createLongRequestBudget } from '@gyblos/node/seller-long-requests';
import { sellerSettings } from '@gyblos/node/seller-settings';
import {
  AGENT_REQUEST_LIMITS,
  BATCH_CHANNEL,
  BATCH_METHODS,
  BatchChannelError,
  batchRequestMs,
  parseBatchChannelRequest,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchStreamFixture } from './support/batch-stream-fixture';
import { BASE, FREE_SELLER_OFFER } from './support/node-config-fixtures';

const LEGACY_MS = 180_000;
const BUYER = 'aa'.repeat(32);
const OTHER = 'bb'.repeat(32);

async function requests() {
  const f = await batchStreamFixture();
  const short = f.request;
  const input = short.params.input;
  const long: BatchChannelRequest = {
    ...short,
    params: {
      ...short.params,
      input: {
        ...input,
        messages: [{ role: 'user', content: 'x'.repeat(70 * 1024) }],
      },
    },
  };
  const tool: BatchChannelRequest = {
    ...short,
    params: {
      ...short.params,
      input: {
        ...input,
        tools: [{ name: 'get_time', parameters: '{"type":"object"}' }],
      },
    },
  };
  const prepare = parseBatchChannelRequest({
    version: BATCH_CHANNEL.version,
    requestId: 'cd'.repeat(16),
    method: BATCH_METHODS.PREPARE,
    params: { quote: short.params.quote, agentLimits: true },
  });
  return { short, long, tool, prepare, input };
}

function code(expected: string) {
  return (error: unknown) =>
    error instanceof BatchChannelError && error.code === expected;
}

void test('a request within the former bounds keeps the former absolute deadline', async () => {
  const { input } = await requests();
  assert.equal(batchRequestMs(input), LEGACY_MS);
});

void test('session deadlines keep the transport base and prompt reading pace', () => {
  assert.equal(LEGACY_MS, TRANSPORT_TIMEOUTS.requestMs);
  assert.equal(
    AGENT_REQUEST_LIMITS.msPerInputToken,
    PROMPT_READING.msPerInputToken,
  );
});

void test('the absolute deadline grows with the input and the answer and stops at twenty minutes', async () => {
  const { input } = await requests();
  const answer = batchRequestMs({ ...input, maxTokens: 1024 });
  assert.ok(answer > LEGACY_MS + (1024 - 128) * 100);
  assert.ok(answer < LEGACY_MS + (1024 - 128) * 100 + 1_000);
  const reading = batchRequestMs({
    ...input,
    messages: [{ role: 'user', content: 'x'.repeat(128 * 1024) }],
  });
  assert.ok(reading >= LEGACY_MS + 32 * 1024 * 10);
  assert.equal(
    batchRequestMs({
      ...input,
      maxTokens: BATCH_CHANNEL.maxOutputTokens,
      messages: [{ role: 'user', content: 'x'.repeat(250 * 1024) }],
    }),
    AGENT_REQUEST_LIMITS.maxRequestMs,
  );
  assert.equal(AGENT_REQUEST_LIMITS.maxRequestMs, 20 * 60 * 1000);
});

void test('a seller with long requests turned off refuses them before any work', async () => {
  const { short, long, prepare } = await requests();
  const budget = createLongRequestBudget(false, () => 0);
  assert.throws(
    () => budget.admit(prepare, BUYER),
    code(PAID_EXECUTION_CODES.UNSUPPORTED),
  );
  assert.throws(
    () => budget.admit(long, BUYER),
    code(PAID_EXECUTION_CODES.UNSUPPORTED),
  );
  assert.equal(budget.admit(short, BUYER), undefined);
});

void test('a buyer that keeps cutting long requests unpaid is refused long requests for a while', async () => {
  const { short, long, prepare } = await requests();
  let now = 1_000_000;
  const budget = createLongRequestBudget(true, () => now);
  const half = SELLER_LONG_REQUESTS.unpaidBudgetMs / 2;
  for (let index = 0; index < 2; index++) {
    const cut = budget.admit(long, BUYER);
    assert.ok(cut);
    now += half;
    cut.failed(PAID_EXECUTION_CODES.CANCELLED);
  }
  assert.throws(() => budget.admit(long, BUYER), code(SESSION_CODES.LIMIT));
  assert.throws(() => budget.admit(prepare, BUYER), code(SESSION_CODES.LIMIT));
  assert.equal(budget.admit(short, BUYER), undefined);
  assert.ok(budget.admit(long, OTHER));
  now += SELLER_LONG_REQUESTS.windowMs;
  assert.ok(budget.admit(long, BUYER));
});

void test('short callable-tool requests count toward the unpaid budget', async () => {
  const { short, tool } = await requests();
  let now = 0;
  const budget = createLongRequestBudget(true, () => now);
  for (let index = 0; index < SELLER_LONG_REQUESTS.maxCuts; index++) {
    const cut = budget.admit(tool, BUYER);
    assert.ok(cut);
    now += 1;
    cut.unpaid();
  }
  assert.throws(() => budget.admit(tool, BUYER), code(SESSION_CODES.LIMIT));
  assert.equal(budget.admit(short, BUYER), undefined);
});

void test('long requests that end without being cut never count against the buyer', async () => {
  const { long } = await requests();
  let now = 0;
  const budget = createLongRequestBudget(true, () => now);
  for (let index = 0; index < 10; index++) {
    assert.ok(budget.admit(long, BUYER));
    now += SELLER_LONG_REQUESTS.unpaidBudgetMs;
  }
  assert.ok(budget.admit(long, BUYER));
});

void test('a long request deadline counts toward the unpaid budget', async () => {
  const { long } = await requests();
  let now = 0;
  const budget = createLongRequestBudget(true, () => now);
  const cut = budget.admit(long, BUYER);
  assert.ok(cut);
  now += SELLER_LONG_REQUESTS.unpaidBudgetMs;
  cut.failed(PAID_EXECUTION_CODES.TIMEOUT);
  assert.throws(() => budget.admit(long, BUYER), code(SESSION_CODES.LIMIT));
});

void test('many quick unpaid cuts reach the budget and seller faults never count', async () => {
  const { long } = await requests();
  let now = 0;
  const budget = createLongRequestBudget(true, () => now);
  for (const code of [
    PAID_EXECUTION_CODES.ENGINE,
    PAID_EXECUTION_CODES.INTERNAL,
    SESSION_CODES.UNAVAILABLE,
    SESSION_CODES.BUSY,
    SESSION_CODES.REQUEST_DECLINED,
  ]) {
    const cut = budget.admit(long, BUYER);
    assert.ok(cut);
    now += SELLER_LONG_REQUESTS.unpaidBudgetMs;
    cut.failed(code);
  }
  for (let index = 0; index < SELLER_LONG_REQUESTS.maxCuts; index++) {
    const cut = budget.admit(long, BUYER);
    assert.ok(cut);
    now += 1;
    cut.failed(SESSION_CODES.BINDING);
  }
  assert.throws(() => budget.admit(long, BUYER), code(SESSION_CODES.LIMIT));
});

void test('a long answer that completes without approval counts until its approval arrives', async () => {
  const { long } = await requests();
  let now = 0;
  const budget = createLongRequestBudget(true, () => now);
  for (let index = 0; index < SELLER_LONG_REQUESTS.maxCuts; index++) {
    const cut = budget.admit(long, BUYER);
    assert.ok(cut);
    now += 1;
    cut.unpaid();
    budget.approved(BUYER, long.params.requestId, long.params.channelId);
  }
  assert.ok(budget.admit(long, BUYER));
  for (let index = 0; index < SELLER_LONG_REQUESTS.maxCuts; index++) {
    const cut = budget.admit(long, BUYER);
    assert.ok(cut);
    now += 1;
    cut.unpaid();
  }
  assert.throws(() => budget.admit(long, BUYER), code(SESSION_CODES.LIMIT));
});

void test('an approval clears only the unpaid execution for its own request', async () => {
  const { long } = await requests();
  const approvedId = long.params.requestId;
  const otherId = '02'.repeat(16);
  let now = 0;
  const budget = createLongRequestBudget(true, () => now);
  const first = budget.admit(long, BUYER);
  assert.ok(first);
  first.unpaid();
  budget.approved(BUYER, otherId, long.params.channelId);
  for (let index = 1; index < SELLER_LONG_REQUESTS.maxCuts; index++) {
    const cut = budget.admit(long, BUYER);
    assert.ok(cut);
    now += 1;
    cut.unpaid();
  }
  assert.throws(() => budget.admit(long, BUYER), code(SESSION_CODES.LIMIT));

  const recovered = createLongRequestBudget(true, () => now);
  for (let index = 0; index < SELLER_LONG_REQUESTS.maxCuts; index++) {
    const cut = recovered.admit(long, BUYER);
    assert.ok(cut);
    now += 1;
    cut.unpaid();
    recovered.approved(BUYER, approvedId, long.params.channelId);
  }
  assert.ok(recovered.admit(long, BUYER));
});

void test('an approval clears only the unpaid execution for its own channel', async () => {
  const { long } = await requests();
  const replacementChannel = '11111111111111111111111111111112';
  assert.notEqual(long.params.channelId, replacementChannel);
  let now = 0;
  const budget = createLongRequestBudget(true, () => now);
  const first = budget.admit(long, BUYER);
  assert.ok(first);
  first.unpaid();
  budget.approved(BUYER, long.params.requestId, replacementChannel);
  for (let index = 1; index < SELLER_LONG_REQUESTS.maxCuts; index++) {
    const cut = budget.admit(long, BUYER);
    assert.ok(cut);
    now += 1;
    cut.unpaid();
  }
  assert.throws(() => budget.admit(long, BUYER), code(SESSION_CODES.LIMIT));
});

void test('config.toml turns long paid requests off with a boolean that defaults to on', () => {
  const read = (limits: string) => {
    const parsed = parseNodeConfig(`${BASE}${FREE_SELLER_OFFER}${limits}`);
    assert.ok(parsed.ok);
    return sellerSettings(parsed.config, {}).limits.longRequests;
  };
  assert.equal(read(''), true);
  assert.equal(read('[limits]\nlong_requests = true\n'), true);
  assert.equal(read('[limits]\nlong_requests = false\n'), false);
  for (const value of ['1', '"false"']) {
    const parsed = parseNodeConfig(
      `${BASE}${FREE_SELLER_OFFER}[limits]\nlong_requests = ${value}\n`,
    );
    assert.equal(parsed.ok, false);
    if (!parsed.ok)
      assert.ok(
        parsed.issues.some((issue) => issue.path === 'limits.long_requests'),
      );
  }
});
