import assert from 'node:assert/strict';
import test from 'node:test';

import {
  LOAD_ENGINES,
  LOAD_PAYMENTS,
} from '../support/concurrency-load/constants';
import {
  engineLineReader,
  type EngineCall,
} from '../support/concurrency-load/engine-stream';
import {
  loadReport,
  type LoadEvidence,
} from '../support/concurrency-load/report';
import { loadOptions, runLoad } from '../support/concurrency-load/runner';
import type { LoadAnswer } from '../support/concurrency-load/stream-ask';

function call(tag: string): EngineCall {
  return {
    tag,
    status: 200,
    startedMs: 0,
    firstTextMs: 10,
    endedMs: 50,
    activeAtStart: 1,
    text: `answer to ${tag}`,
    finish: 'stop',
    inputTokens: 12,
    outputTokens: 5,
    readTokensPerSecond: null,
    cut: false,
  };
}

function answer(buyer: number): LoadAnswer {
  const tag = `[load-b${buyer}-r1]`;
  return {
    tag,
    buyer,
    round: 1,
    status: 200,
    error: null,
    startedMs: 0,
    firstTextMs: 10,
    endedMs: 50,
    text: `answer to ${tag}`,
    inputTokens: 12,
    outputTokens: 5,
    execution: 'paid',
    approvedAtomic: '8',
    cumulativeAtomic: '8',
  };
}

function evidence(): LoadEvidence {
  return {
    warmup: [],
    answers: [answer(0), answer(1)],
    calls: [call('[load-b0-r1]'), call('[load-b1-r1]')],
    enginePeak: 2,
    buyerNodeIds: ['first', 'second'],
    receipts: ['first', 'second'].map((buyerNodeId) => ({
      buyerNodeId,
      inputTokens: 12,
      outputTokens: 5,
    })),
    samples: [],
  };
}

void test('matching answers, engine calls, receipts and channel totals raise no finding', () => {
  assert.deepEqual(loadReport(evidence()).checks, {
    textMismatches: [],
    tokenDifferences: [],
    receiptsMissing: [],
    paidAnswers: 2,
    channelTotalsWrong: 0,
  });
});

void test('an answer that reached the wrong buyer is reported', () => {
  const crossed = evidence();
  const [first, second] = crossed.answers;
  assert.ok(first && second);
  [first.text, second.text] = [second.text, first.text];
  assert.deepEqual(loadReport(crossed).checks.textMismatches, [
    '[load-b0-r1]',
    '[load-b1-r1]',
  ]);
});

void test('a token count that differs from the engine is reported', () => {
  const wrong = evidence();
  assert.ok(wrong.answers[0]);
  wrong.answers[0].outputTokens = 7;
  const { checks } = loadReport(wrong);
  assert.deepEqual(checks.tokenDifferences, [
    { input: 0, output: 2, finish: 'stop', tag: '[load-b0-r1]' },
  ]);
  assert.deepEqual(checks.receiptsMissing, ['buyer 0: 12/7']);
});

void test('a missing receipt and a wrong channel total are reported', () => {
  const wrong = evidence();
  assert.ok(wrong.answers[1]);
  wrong.answers[1].cumulativeAtomic = '24';
  const { checks } = loadReport({
    ...wrong,
    receipts: wrong.receipts.slice(1),
  });
  assert.deepEqual(checks.receiptsMissing, ['buyer 0: 12/5']);
  assert.equal(checks.channelTotalsWrong, 1);
});

void test('the reader takes text and counts from both engine formats', () => {
  const openai = { ...call('a'), text: '', outputTokens: null };
  const readOpenAi = engineLineReader(openai, () => 1);
  readOpenAi(Buffer.from('data: {"choices":[{"delta":{"content":"he'));
  readOpenAi(
    Buffer.from(
      'llo"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":1}}\n\ndata: [DONE]\n\n',
    ),
  );
  assert.deepEqual(
    [openai.text, openai.inputTokens, openai.outputTokens],
    ['hello', 3, 1],
  );
  const ollama = { ...call('b'), text: '', outputTokens: null };
  engineLineReader(
    ollama,
    () => 1,
  )(
    Buffer.from(
      '{"response":"hi","done":false}\n{"response":"","done":true,"done_reason":"length","prompt_eval_count":100,"eval_count":2,"prompt_eval_duration":500000000}\n',
    ),
  );
  assert.deepEqual(
    [
      ollama.text,
      ollama.inputTokens,
      ollama.outputTokens,
      ollama.readTokensPerSecond,
    ],
    ['hi', 100, 2, 200],
  );
});

void test('an unknown engine or a fractional buyer count is refused', () => {
  assert.throws(() => loadOptions(['--engine', 'unknown']), /Unknown value/);
  assert.throws(() => loadOptions(['--buyers', '1.5']), /whole number/);
});

void test('simultaneous buyers of a real seller get their own answer and matching receipts', async () => {
  const { report } = await runLoad({
    ...loadOptions([]),
    engine: LOAD_ENGINES.PACED,
    payment: LOAD_PAYMENTS.PAID,
    buyers: 2,
    rounds: 1,
    maxTokens: 8,
    pacedMs: 20,
  });
  assert.ok(report.answered >= 1, JSON.stringify(report.errors));
  assert.deepEqual(report.checks, {
    textMismatches: [],
    tokenDifferences: [],
    receiptsMissing: [],
    paidAnswers: report.answered,
    channelTotalsWrong: 0,
  });
});

void test('a seller with a limit of 3 in config.toml answers three buyers at once', async () => {
  const { report, receipts, afterLoad } = await runLoad({
    ...loadOptions([]),
    engine: LOAD_ENGINES.PACED,
    payment: LOAD_PAYMENTS.MIXED,
    buyers: 3,
    rounds: 1,
    maxTokens: 64,
    pacedMs: 50,
    limit: 3,
  });
  assert.deepEqual(report.errors, {});
  assert.equal(report.enginePeak, 3);
  assert.equal(receipts.stored, receipts.expected);
  assert.deepEqual(report.checks, {
    textMismatches: [],
    tokenDifferences: [],
    receiptsMissing: [],
    paidAnswers: 1,
    channelTotalsWrong: 0,
  });
  for (const row of afterLoad)
    assert.deepEqual(row.before, { reservedAtomic: '0', unresolved: 0 });
});
