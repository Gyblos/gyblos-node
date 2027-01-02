import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import {
  chunk,
  DONE,
  finish,
  sse,
  startFakeOpenAi,
  usage,
} from '../support/fake-openai';
import {
  ANSWER_OUTCOMES,
  type AnswerOutcome,
} from '../support/request-baseline/constants';
import {
  observeAnswer,
  type ObservedAnswer,
} from '../support/request-baseline/observe';

const WAIT_MS = 120;
const MIN_MS = WAIT_MS / 2;
const LIMIT_MS = 5_000;
const ROLE = sse({ choices: [{ index: 0, delta: { role: 'assistant' } }] });
const TOOL = sse({
  choices: [{ index: 0, delta: { tool_calls: [{ index: 0 }] } }],
});
const THOUGHT = sse({
  choices: [{ index: 0, delta: { reasoning_content: 'PRIVATE_CANARY' } }],
});
const EMBEDDED = sse({
  choices: [{ index: 0, delta: { content: 'end' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 3, completion_tokens: 2 },
});

type Step = string | number;

function play(...steps: Step[]) {
  return (response: ServerResponse) => {
    void (async () => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.flushHeaders();
      for (const step of steps)
        if (typeof step === 'number') await delay(step);
        else response.write(step);
      response.end();
    })();
  };
}

async function observed(
  completion: (response: ServerResponse) => void,
  timeoutMs = LIMIT_MS,
  cancel?: AbortSignal,
) {
  const engine = await startFakeOpenAi(completion);
  try {
    return await observeAnswer(
      `${engine.base}/chat/completions`,
      { method: 'POST', body: '{}' },
      timeoutMs,
      cancel,
    );
  } finally {
    await engine.close();
  }
}

function waited(from: number | null, to: number | null) {
  assert.ok(from !== null && to !== null);
  assert.ok(to - from >= MIN_MS, `${to - from} ms`);
}

void test('a role-only chunk is not the first text, and a delayed first text is measured from the request', async () => {
  const answer = await observed(
    play(ROLE, WAIT_MS, chunk('a'), finish(), usage(), DONE),
  );
  assert.equal(answer.outcome, ANSWER_OUTCOMES.COMPLETE);
  waited(answer.firstEventMs, answer.firstTextMs);
  waited(answer.sentMs, answer.firstTextMs);
});

void test('a seller that answers late moves every mark, not only the end', async () => {
  const answer = await observed((response) => {
    setTimeout(
      () => play(chunk('a'), finish(), usage(), DONE)(response),
      WAIT_MS,
    );
  });
  waited(answer.sentMs, answer.firstEventMs);
});

void test('a long decode falls between the first and the last text', async () => {
  const answer = await observed(
    play(chunk('a'), WAIT_MS, chunk('bc'), finish(), usage(), DONE),
  );
  waited(answer.firstTextMs, answer.lastTextMs);
  assert.equal(answer.characters, 3);
});

void test('a delayed close falls after the final usage', async () => {
  const answer = await observed(
    play(chunk('a'), finish(), usage(), DONE, WAIT_MS),
  );
  assert.equal(answer.outcome, ANSWER_OUTCOMES.COMPLETE);
  waited(answer.usageMs, answer.endMs);
});

void test('usage embedded in the last text chunk is read', async () => {
  const answer = await observed(play(EMBEDDED, DONE));
  assert.equal(answer.outcome, ANSWER_OUTCOMES.COMPLETE);
  assert.deepEqual([answer.inputTokens, answer.outputTokens], [3, 2]);
});

void test('hidden reasoning has its own mark and no observed text is kept', async () => {
  const answer = await observed(
    play(THOUGHT, WAIT_MS, chunk('PRIVATE_CANARY'), finish(), usage(), DONE),
  );
  waited(answer.firstReasoningMs, answer.firstTextMs);
  assert.ok(!JSON.stringify(answer).includes('PRIVATE_CANARY'));
});

void test('every ending that is not a complete answer has its own outcome', async () => {
  const endings: [AnswerOutcome, (response: ServerResponse) => void][] = [
    [ANSWER_OUTCOMES.NO_TEXT, play(chunk(''), finish(), usage(), DONE)],
    [ANSWER_OUTCOMES.TOOL_ONLY, play(TOOL, finish(), usage(), DONE)],
    [ANSWER_OUTCOMES.MISSING_USAGE, play(chunk('a'), finish(), DONE)],
    [ANSWER_OUTCOMES.TRUNCATED, play(chunk('a'), usage(), DONE)],
    [ANSWER_OUTCOMES.TRUNCATED, play(chunk('a'), finish(), usage())],
    [ANSWER_OUTCOMES.ERROR, play(chunk('a'), sse({ error: { code: 'X' } }))],
    [ANSWER_OUTCOMES.ERROR, play('data: {broken\n\n')],
    [
      ANSWER_OUTCOMES.REFUSED,
      (response) => void response.writeHead(429).end('PRIVATE_CANARY'),
    ],
  ];
  const found: ObservedAnswer[] = [];
  for (const [, completion] of endings) found.push(await observed(completion));
  assert.deepEqual(
    found.map((answer) => answer.outcome),
    endings.map(([outcome]) => outcome),
  );
  assert.ok(!JSON.stringify(found).includes('PRIVATE_CANARY'));
});

void test('a time limit and a cancellation are told apart, and keep the marks they reached', async () => {
  const slow = () => play(chunk('a'), LIMIT_MS, finish(), usage(), DONE);
  const late = await observed(slow(), WAIT_MS);
  assert.equal(late.outcome, ANSWER_OUTCOMES.TIMED_OUT);
  assert.notEqual(late.firstTextMs, null);
  const cancel = new AbortController();
  setTimeout(() => cancel.abort(), WAIT_MS);
  const stopped = await observed(slow(), LIMIT_MS, cancel.signal);
  assert.equal(stopped.outcome, ANSWER_OUTCOMES.CANCELLED);
  assert.notEqual(stopped.firstTextMs, null);
  assert.equal(stopped.usageMs, null);
});
