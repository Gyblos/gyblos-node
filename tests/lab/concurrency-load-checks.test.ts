import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { cliE2eUntil } from '../support/cli-e2e-wait';
import {
  chargeChecks,
  type ChargeEvidence,
} from '../support/concurrency-load/charges';
import {
  engineLineReader,
  type EngineCall,
} from '../support/concurrency-load/engine-stream';
import { startEngineTap } from '../support/concurrency-load/engine-tap';
import { startPacedEngine } from '../support/concurrency-load/paced-engine';
import { heldIn } from '../support/concurrency-load/recovery';
import {
  loadProblems,
  loadReport,
  type LoadEvidence,
} from '../support/concurrency-load/report';
import { keepRigCurrent } from '../support/concurrency-load/rig-clock';
import { loadOptions } from '../support/concurrency-load/runner';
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
    limit: 2,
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
    receiptsWithoutAnswer: [],
    limitExceeded: false,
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

void test('the synthetic engine answers each question with its own text and count', async () => {
  const engine = await startPacedEngine(1);
  const tap = await startEngineTap(engine.base, '/v1');
  try {
    const tags = ['[load-b0-r1]', '[load-b1-r1]', '[load-b0-r2]'];
    await Promise.all(
      tags.map(async (tag) => {
        const response = await fetch(tap.base + '/chat/completions', {
          method: 'POST',
          body: JSON.stringify({
            max_tokens: 3,
            messages: [{ role: 'user', content: `${tag} question` }],
          }),
        });
        await response.text();
      }),
    );
    const byTag = tags.map((tag) => tap.calls.find((row) => row.tag === tag));
    assert.equal(new Set(byTag.map((row) => row?.text)).size, 3);
    assert.notEqual(byTag[0]?.inputTokens, byTag[1]?.inputTokens);
    assert.deepEqual(
      byTag.map((row) => row?.outputTokens),
      [3, 3, 3],
    );
  } finally {
    await tap.close();
    await engine.close();
  }
});

void test('more requests at once than the limit and a surplus receipt are reported', () => {
  const wrong = evidence();
  const { checks } = loadReport({
    ...wrong,
    limit: 1,
    receipts: [...wrong.receipts, wrong.receipts[0]!],
  });
  assert.equal(checks.limitExceeded, true);
  assert.deepEqual(checks.receiptsWithoutAnswer, ['buyer 0: 12/5']);
});

void test('a channel that is not ready counts as unresolved', () => {
  assert.deepEqual(
    heldIn([{ ready: false, uncertain: false, stored: undefined }]),
    {
      channels: 1,
      reservedAtomic: '0',
      unresolved: 1,
    },
  );
});

void test('a failed login renewal is counted and stopping waits for the one in flight', async () => {
  let started = 0;
  let ended = 0;
  const clock = keepRigCurrent(
    {
      renewLogins: async () => {
        started++;
        await delay(5);
        ended++;
        throw new Error('refused');
      },
      chain: { sync: () => undefined, vm: { advance: () => undefined } },
    },
    1,
  );
  await cliE2eUntil(
    async () => started || undefined,
    () => undefined,
    'a login renewal has started',
  );
  await clock.stop();
  assert.equal(ended, started);
  assert.equal(clock.failures(), started);
});

const SETTLED = {
  answered: true,
  after: { reservedAtomic: '0', unresolved: 0 },
};

void test('a load with a finding, or without any answer, fails', () => {
  const clean = loadReport(evidence());
  assert.deepEqual(loadProblems(clean, NO_CHARGE_FINDING, [SETTLED]), []);
  assert.deepEqual(
    loadProblems(
      clean,
      { ...NO_CHARGE_FINDING, servedTwice: ['[load-b0-r1]'] },
      [SETTLED],
    ),
    ['servedTwice'],
  );
  assert.deepEqual(
    loadProblems({ ...clean, answered: 0 }, NO_CHARGE_FINDING, [SETTLED]),
    ['nothingAnswered'],
  );
});

void test('a buyer that never recovers or keeps something reserved fails the load', () => {
  const clean = loadReport(evidence());
  const problems = (row: Partial<typeof SETTLED>) =>
    loadProblems(clean, NO_CHARGE_FINDING, [SETTLED, { ...SETTLED, ...row }]);
  assert.deepEqual(problems({ answered: false }), ['notRecovered']);
  assert.deepEqual(
    problems({ after: { reservedAtomic: '8', unresolved: 0 } }),
    ['stillReserved'],
  );
  assert.deepEqual(
    problems({ after: { reservedAtomic: '0', unresolved: 1 } }),
    ['stillReserved'],
  );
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

function charged(): ChargeEvidence {
  const charge = {
    buyerNodeId: 'first',
    channelId: 'channel',
    inputTokens: 12,
    outputTokens: 5,
    amountAtomic: '8',
  };
  return {
    answers: [
      answer(0),
      { ...answer(0), tag: '[load-b0-r2]', cumulativeAtomic: '16' },
    ],
    calls: [call('[load-b0-r1]'), call('[load-b0-r2]')],
    buyerNodeIds: ['first'],
    paid: () => true,
    charges: [
      { ...charge, baseAtomic: '0', cumulativeAtomic: '8' },
      { ...charge, baseAtomic: '8', cumulativeAtomic: '16' },
    ],
  };
}

const NO_CHARGE_FINDING = {
  refusedButServed: [],
  servedTwice: [],
  chargesLost: [],
  chargesWithoutAnswer: [],
  brokenChannels: [],
};

void test('one engine call and one charge per answer raise no finding', () => {
  assert.deepEqual(chargeChecks(charged()), NO_CHARGE_FINDING);
});

void test('readiness checks of the seller are not taken for repeated requests', () => {
  const checked = charged();
  const probe = { ...call(''), tag: null };
  assert.deepEqual(
    chargeChecks({ ...checked, calls: [...checked.calls, probe, probe] }),
    NO_CHARGE_FINDING,
  );
});

void test('a refused request that reached the engine or was charged is reported', () => {
  const refused = charged();
  Object.assign(refused.answers[1]!, {
    error: 'BUSY',
    approvedAtomic: null,
    cumulativeAtomic: null,
  });
  assert.deepEqual(chargeChecks(refused), {
    ...NO_CHARGE_FINDING,
    refusedButServed: ['[load-b0-r2]'],
    chargesWithoutAnswer: ['buyer 0: 12/5/8/16'],
  });
});

void test('a request served twice and an answer without its charge are reported', () => {
  const wrong = charged();
  assert.deepEqual(
    chargeChecks({
      ...wrong,
      calls: [...wrong.calls, call('[load-b0-r2]')],
      charges: wrong.charges.slice(1),
    }),
    {
      ...NO_CHARGE_FINDING,
      servedTwice: ['[load-b0-r2]'],
      chargesLost: ['buyer 0: 12/5/8/8'],
      brokenChannels: ['buyer 0'],
    },
  );
});

void test('a charge to a buyer outside the load is reported', () => {
  const wrong = charged();
  assert.deepEqual(
    chargeChecks({
      ...wrong,
      charges: [
        ...wrong.charges,
        { ...wrong.charges[0]!, buyerNodeId: 'stranger' },
      ],
    }),
    { ...NO_CHARGE_FINDING, chargesWithoutAnswer: ['unknown buyer: 12/5/8/8'] },
  );
});

void test('a paying buyer answered without any charge is reported', () => {
  const free = charged();
  Object.assign(free.answers[1]!, {
    approvedAtomic: null,
    cumulativeAtomic: null,
  });
  assert.deepEqual(
    chargeChecks({ ...free, charges: free.charges.slice(0, 1) }),
    { ...NO_CHARGE_FINDING, chargesLost: ['buyer 0: 12/5/none/none'] },
  );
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

void test('an unknown engine, a fractional count, a mixed Ollama load or a remote engine is refused', () => {
  assert.throws(() => loadOptions(['--engine', 'unknown']), /Unknown value/);
  assert.throws(() => loadOptions(['--buyers', '1.5']), /whole number/);
  assert.throws(
    () => loadOptions(['--engine', 'ollama', '--payment', 'mixed']),
    /cannot be mixed/,
  );
  assert.throws(
    () => loadOptions(['--engine-url', 'http://192.0.2.1:8000/v1']),
    /loopback/,
  );
});
