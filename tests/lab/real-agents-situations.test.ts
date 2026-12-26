import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';

import type { GatewayRequest } from '../support/coding-agents/gateway';
import { measureRun } from '../support/coding-agents/measure';
import {
  REAL_MODELS,
  REAL_STOPS,
  type RealStop,
} from '../support/coding-agents/real/constants';
import { moneyLedger } from '../support/coding-agents/real/ledger';
import {
  realProvider,
  type RealCall,
} from '../support/coding-agents/real/provider';
import {
  chargeProblem,
  savedResult,
  situationResult,
  type RealResult,
  type RealRunOptions,
} from '../support/coding-agents/real/run';
import {
  REAL_MODES,
  realLine,
  realSession,
} from '../support/coding-agents/real/session';
import { REAL_SITUATIONS } from '../support/coding-agents/real/situations';
import { realBlocking } from '../support/coding-agents/real/verdict';
import { DONE, finish, sse } from '../support/fake-openai';

const ONE_TOOL = '{"user":"Task-1","parallel_tool_calls":false}';
const asked = (
  from: number,
  to: number,
  status: number,
  more: Partial<GatewayRequest> = {},
): GatewayRequest => ({
  path: '/v1/chat/completions',
  body: 'Task-1',
  startedAt: from,
  endedAt: to,
  status,
  ...more,
});
const called = (
  from: number,
  to: number,
  more: Partial<RealCall> = {},
): RealCall => ({
  task: '1',
  step: 1,
  compaction: false,
  toolResults: 0,
  input: 1,
  output: 1,
  cut: false,
  paid: { least: [1, 1], most: [1, 1] },
  startedAt: from,
  endedAt: to,
  ...more,
});
const judged = (
  requests: GatewayRequest[],
  calls: readonly RealCall[],
  stopped: RealStop | null = null,
) => {
  const gateway = { requests, outside: [] };
  return realBlocking({
    gateway,
    calls,
    measured: measureRun(gateway, calls),
    stopped,
  });
};
const result = (more: Partial<RealResult> = {}): RealResult => ({
  model: REAL_MODELS[0].id,
  tool: 'codex',
  round: 1,
  situation: null,
  untested: null,
  passed: true,
  blocking: [],
  notes: [],
  stopped: null,
  seconds: 30,
  steps: 5,
  inputTokens: 1,
  outputTokens: 1,
  cutAnswers: 0,
  firstAnswerMs: 21_000,
  longestAddedMs: 900,
  longestPauseMs: 0,
  refused: {},
  retries: 0,
  providerFailures: 0,
  compactions: 0,
  correct: true,
  usd: 0.001,
  ...more,
});

void test('an answer cut at its second tool call is not blamed on Gyblos when the tool asked for one', () => {
  const left = called(100, 800, { hungUp: true, tools: 2 });
  assert.deepEqual(
    judged([asked(0, 900, 200, { body: ONE_TOOL })], [left]),
    [],
  );
  assert.match(judged([asked(0, 900, 200)], [left]).join(), /cut 1 answers/);
  for (const tools of [0, 1])
    assert.match(
      judged(
        [asked(0, 900, 200, { body: ONE_TOOL })],
        [called(100, 800, { hungUp: true, tools })],
      ).join(),
      /cut 1 answers/,
    );
  assert.match(
    judged(
      [asked(0, 900, 200, { body: ONE_TOOL, failure: 'no end' })],
      [left],
    ).join(),
    /cut 1 answers/,
  );
});

void test('several tool calls for a question that asked for one are blamed on Gyblos', () => {
  const body = (calls: number) =>
    JSON.stringify({
      messages: [
        { role: 'user', content: 'Task-1' },
        {
          role: 'assistant',
          tool_calls: Array.from({ length: calls }, () => 1),
        },
      ],
      parallel_tool_calls: false,
    });
  const answered = [called(100, 800)];
  assert.deepEqual(
    judged([asked(0, 900, 200, { body: body(1) })], answered),
    [],
  );
  assert.match(
    judged([asked(0, 900, 200, { body: body(2) })], answered).join(),
    /several tool calls/,
  );
});

void test('only a question for one tool may be charged less than all the calls of its answer', async (t) => {
  const results = await mkdtemp(join(tmpdir(), 'gyblos-real-situations-'));
  t.after(() => rm(results, { recursive: true, force: true }));
  const usage = { prompt_tokens: 100, completion_tokens: 40 };
  const least = async (oneTool: boolean, indexes: readonly number[]) => {
    const provider = await realProvider({
      model: REAL_MODELS[0],
      key: 'synthetic',
      ledger: moneyLedger(join(results, 'money.json'), 1),
      oneTool,
      request: () =>
        Promise.resolve(
          new Response(
            indexes
              .map((index) =>
                sse({
                  choices: [{ index: 0, delta: { tool_calls: [{ index }] } }],
                }),
              )
              .join('') +
              finish('tool_calls') +
              sse({ choices: [], usage }) +
              DONE,
          ),
        ),
    });
    try {
      const reply = await fetch(`${provider.base}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${provider.token}` },
        body: JSON.stringify({
          messages: [{ role: 'user', content: 'Task-1: hi' }],
          max_tokens: 4096,
        }),
      });
      await reply.text();
      const [call] = provider.calls;
      assert.deepEqual(call?.paid.most, [100, 40]);
      return call.paid.least;
    } finally {
      await provider.close();
    }
  };
  assert.deepEqual(await least(true, [0, 1]), [100, 1]);
  assert.deepEqual(await least(true, [0, 0]), [100, 40]);
  assert.deepEqual(await least(false, [0, 1]), [100, 40]);
});

void test('the charge is read once the last question and the last recharge are settled', async () => {
  const { OPEN, RECHARGING } = BUYER_CHANNEL_STATES;
  const reserved = ['7', '0', '0'];
  const states = [OPEN, RECHARGING, OPEN];
  let looks = -1;
  const books = {
    listed: () => {
      looks++;
      return Promise.resolve({ reservedAtomic: reserved[looks] ?? '0' });
    },
    rows: () =>
      Promise.resolve([{ state: states[looks] ?? OPEN, depositAtomic: '1' }]),
    money: () => {
      assert.ok(looks >= 2, 'The charge was read too early');
      return Promise.resolve(1n);
    },
  };
  assert.equal(await chargeProblem(books), undefined);
  assert.match(
    (await chargeProblem({
      ...books,
      money: () => assert.fail('The key spent 1, not 2 to 2'),
    })) ?? '',
    /The key spent 1, not 2 to 2/,
  );
});

void test('a channel replaced instead of recharged, or that cannot be read, is blamed on Gyblos', async () => {
  const books = (
    deposits: () => Promise<readonly { depositAtomic: string }[]>,
    replaced: bigint,
  ) => ({
    rows: async () =>
      (await deposits()).map((row) => ({
        ...row,
        state: BUYER_CHANNEL_STATES.OPEN,
      })),
    replacedAtomic: () => Promise.resolve(replaced),
  });
  const long = REAL_SITUATIONS.find(({ name }) => name === 'long')!;
  const seen = (rows: Parameters<typeof books>[0], replaced = 0n) =>
    situationResult(long, books(rows, replaced), {
      questions: [],
      compactions: 1,
    });
  const deposit = (depositAtomic: string) => ({ depositAtomic });
  assert.deepEqual(await seen(() => Promise.resolve([deposit('400000')])), {
    untested: null,
    blocking: [],
  });
  assert.deepEqual(await seen(() => Promise.resolve([deposit('200000')])), {
    untested: 'The channel was never recharged',
    blocking: [],
  });
  for (const rows of [[], [deposit('200000')], [deposit('400000')]]) {
    const { blocking } = await seen(() => Promise.resolve(rows), 14_400n);
    assert.match(
      blocking.join(),
      /replaced the channel instead of recharging it/,
    );
  }
  const unread = await seen(() => Promise.reject(new Error('synthetic')));
  assert.match(unread.blocking.join(), /could not be read/);
});

void test('a full conversation that the tool compacts is not a refusal of Gyblos', () => {
  const full = asked(1000, 1010, 400, {
    body: `Task-1${'x'.repeat(BATCH_CHANNEL.inputBytes)}`,
    failure: `{"message":"at most ${BATCH_CHANNEL.inputBytes} bytes","gyblos_never_sent":true}`,
  });
  const first = [asked(0, 900, 200), called(100, 800)] as const;
  const compacts = called(1100, 1800, { compaction: true });
  assert.deepEqual(
    judged([first[0], full, asked(1050, 1900, 200)], [first[1], compacts]),
    [],
  );
  assert.match(
    judged([first[0], full], [first[1]]).join(),
    /Gyblos refused: 400/,
  );
});

void test('a test without money left does not say that no question reached the model', () => {
  assert.deepEqual(judged([asked(0, 900, 503)], [], REAL_STOPS.MONEY), []);
  assert.match(judged([asked(0, 900, 503)], []).join(), /No question reached/);
});

void test('each result is one line that says why it did not pass', () => {
  assert.match(
    realLine(result()),
    /^PASS deepseek-v4\.1-flash-1214 round 1 codex: 5 steps .* the work is correct\.$/,
  );
  for (const [row, words] of [
    [
      { blocking: ['Gyblos cut 1 answers'], notes: ['The hidden tests fail'] },
      /^FAIL .*correct\. Gyblos cut 1 answers\. The hidden tests fail\.$/,
    ],
    [
      { stopped: REAL_STOPS.MONEY },
      /^STOPPED .*correct\. The money limit of this test was reached\.$/,
    ],
    [
      { stopped: REAL_STOPS.PROVIDER },
      /^STOPPED .*correct\. OpenRouter refused the request, so check the key and its money\.$/,
    ],
    [
      { situation: 'long', untested: 'The channel was never recharged' },
      /^NOT TESTED deepseek-v4\.1-flash-1214 long codex: .*\. The channel was never recharged\.$/,
    ],
    [{ notes: ['The tool ended with code 1'] }, /^FAIL .* code 1\.$/],
  ] as const) {
    const line = realLine(result({ passed: false, ...row }));
    assert.match(line, words);
    assert.ok(!line.includes('\n'));
  }
});

void test('a run that OpenRouter spoiled, or that did not test its situation, is done again', async (t) => {
  const results = await mkdtemp(join(tmpdir(), 'gyblos-real-situations-'));
  t.after(() => rm(results, { recursive: true, force: true }));
  await mkdir(join(results, 'one'));
  const kept = async (row: Partial<RealResult>) => {
    await writeFile(
      join(results, 'one/result.json'),
      JSON.stringify(result(row)),
    );
    return (await savedResult(results, 'one')) !== undefined;
  };
  assert.equal(await kept({}), true);
  assert.equal(await kept({ providerFailures: 1 }), true);
  assert.equal(await kept({ passed: false }), true);
  assert.equal(await kept({ passed: false, providerFailures: 1 }), false);
  assert.equal(await kept({ passed: false, untested: 'no' }), false);
  const blocking = ['The charge is not exact: The key spent 9, not 1 to 1'];
  for (const also of [
    { providerFailures: 1 },
    { untested: 'no' },
    { stopped: REAL_STOPS.MONEY },
  ])
    assert.equal(await kept({ passed: false, blocking, ...also }), true);
  assert.equal(await kept({ passed: false, stopped: 'money' }), false);
});

void test('the full mode does every situation once with each model', async (t) => {
  const results = await mkdtemp(join(tmpdir(), 'gyblos-real-situations-'));
  t.after(() => rm(results, { recursive: true, force: true }));
  const keyFile = join(results, 'synthetic.env');
  await writeFile(keyFile, 'OPENROUTER_API_KEY=synthetic\n', { mode: 0o600 });
  const done: string[] = [];
  const said: string[] = [];
  const run = ({ agent, model, round, situation }: RealRunOptions) => {
    done.push(`${model.id} ${situation?.name ?? round} ${agent.tool}`);
    return Promise.resolve(
      result({ model: model.id, tool: agent.tool, round }),
    );
  };
  assert.ok(
    await realSession(
      {
        mode: REAL_MODES.FULL,
        keyFile,
        results,
        request: () =>
          Promise.resolve(
            Response.json({ data: { limit: 5, limit_remaining: 5 } }),
          ),
        signal: new AbortController().signal,
        say: (line) => said.push(line),
      },
      run,
    ),
  );
  assert.equal(new Set(done).size, 30);
  for (const { id } of REAL_MODELS)
    for (const { name, agent } of REAL_SITUATIONS)
      assert.ok(done.includes(`${id} ${name} ${agent.tool}`));
  assert.match(said.join('\n'), /30 of 30 runs passed/);
});
