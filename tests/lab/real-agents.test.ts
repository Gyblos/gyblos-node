import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  chmod,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { cliE2eUntil } from '../support/cli-e2e-wait';
import {
  agentGateway,
  type GatewayRequest,
} from '../support/coding-agents/gateway';
import { measureRun } from '../support/coding-agents/measure';
import { REAL_MODELS, REAL_RUN } from '../support/coding-agents/real/constants';
import {
  checkProviderKey,
  readProviderKey,
} from '../support/coding-agents/real/key';
import { moneyLedger } from '../support/coding-agents/real/ledger';
import {
  realProvider,
  type RealCall,
} from '../support/coding-agents/real/provider';
import { REAL_MODES, realSession } from '../support/coding-agents/real/session';
import { realBlocking } from '../support/coding-agents/real/verdict';
import { chunk, DONE, finish, sse } from '../support/fake-openai';

const KEY = `sk-synthetic-${randomUUID()}`;
const [MODEL] = REAL_MODELS;

async function folder(t: TestContext) {
  const path = await mkdtemp(join(tmpdir(), 'gyblos-real-agents-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}
async function keyFile(t: TestContext, text: string, mode = 0o600) {
  const file = join(await folder(t), 'openrouter.env');
  await writeFile(file, text);
  await chmod(file, mode);
  return file;
}
const account =
  (data: object, status = 200) =>
  () =>
    Promise.resolve(Response.json({ data }, { status }));

void test('the key is read from one private line, and a refusal never shows it', async (t) => {
  const line = `OPENROUTER_API_KEY=${KEY}\n`;
  assert.equal(await readProviderKey(await keyFile(t, line)), KEY);
  const link = join(await folder(t), 'link.env');
  await symlink(await keyFile(t, line), link);
  for (const [file, reason] of [
    [await keyFile(t, 'OPENROUTER_API_KEY=\n'), /The key is empty/],
    [await keyFile(t, ''), /must hold one line/],
    [await keyFile(t, `${KEY}\n`), /must hold one line/],
    [await keyFile(t, line + line), /must hold one line/],
    [await keyFile(t, line, 0o644), /chmod 600/],
    [await keyFile(t, line, 0o640), /chmod 600/],
    [link, /cannot be opened/],
    [join(await folder(t), 'none.env'), /cannot be opened/],
  ] as const)
    await assert.rejects(readProviderKey(file), (error: Error) => {
      assert.match(error.message, reason);
      assert.ok(!String(error.stack).includes(KEY));
      return true;
    });
});

void test('a key without a limit, or with a higher one, is refused', async () => {
  const left = { limit: 5, limit_remaining: 4.5 };
  assert.equal(await checkProviderKey(KEY, account(left)), 4.5);
  for (const [answer, reason] of [
    [account({ limit: null, limit_remaining: null }), /no spending limit/],
    [account({ limit: 50, limit_remaining: 50 }), /may spend 50 USD/],
    [account({ limit: 5, limit_remaining: 0 }), /no money left/],
    [account({}, 401), /did not accept the key \(status 401\)/],
    [() => Promise.reject(new Error(KEY)), /did not answer/],
  ] as const)
    await assert.rejects(checkProviderKey(KEY, answer), (error: Error) => {
      assert.match(error.message, reason);
      assert.ok(!String(error.stack).includes(KEY));
      return true;
    });
});

void test('the money already spent counts after a restart, also what was in flight', async (t) => {
  const file = join(await folder(t), 'money.json');
  const first = moneyLedger(file, 1);
  assert.ok(first.hold(0.4));
  first.settle(0.4, 0.1);
  assert.ok(first.hold(0.5));
  const second = moneyLedger(file, 1);
  assert.equal(second.total(), 0.6);
  assert.ok(!second.hold(0.41));
  assert.ok(!moneyLedger(file, 1, 0.1).hold(0.11));
  await writeFile(file, '{"usd":-3}\n');
  assert.throws(() => moneyLedger(file, 1), /damaged/);
});

async function provider(
  t: TestContext,
  totalUsd: number,
  reply: (init: RequestInit) => Response,
) {
  const ledger = moneyLedger(join(await folder(t), 'money.json'), totalUsd);
  const sent: { url: string; init: RequestInit }[] = [];
  const started = await realProvider({
    model: MODEL,
    key: KEY,
    ledger,
    request: (url, init = {}) => {
      sent.push({ url: String(url), init });
      return Promise.resolve(reply(init));
    },
  });
  t.after(started.close);
  const ask = (token = started.token) =>
    fetch(`${started.base}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({
        messages: [{ role: 'user', content: 'Task-1: hi' }],
        max_tokens: 4096,
      }),
    });
  return { started, sent, ledger, ask };
}
const answered = (usage: object) =>
  new Response(
    `: OPENROUTER PROCESSING\n\n${chunk('hello')}${finish()}${sse({ choices: [], usage })}${DONE}`,
  );

void test('only the seller gets an answer, and each call costs what the provider reports', async (t) => {
  const { started, sent, ledger, ask } = await provider(t, 1, () =>
    answered({ prompt_tokens: 12, completion_tokens: 3, cost: 0.25 }),
  );
  assert.equal((await ask('wrong')).status, 401);
  assert.equal(sent.length, 0);
  assert.match(await (await ask()).text(), /hello/);
  assert.equal(ledger.total(), 0.25);
  const [{ input, output, usd }] = started.calls as [(typeof started.calls)[0]];
  assert.deepEqual([input, output, usd], [12, 3, 0.25]);
  assert.equal(sent[0]!.url, `${REAL_RUN.upstream}/chat/completions`);
  const body = JSON.parse(String(sent[0]!.init.body));
  assert.equal(body.model, MODEL.upstream);
  assert.deepEqual(body.reasoning, { enabled: false });
  assert.deepEqual(body.provider.max_price, { prompt: 0.04, completion: 0.2 });
  assert.ok(!JSON.stringify(started.calls).includes(KEY));
});

void test('a call that does not fit in the money limit is never sent', async (t) => {
  const { started, sent, ask } = await provider(t, 0.0001, () => answered({}));
  assert.equal((await ask()).status, 402);
  assert.equal(sent.length, 0);
  assert.equal(started.stopped(), 'money');
  assert.ok(started.stopping.aborted);
});

void test('an answer without usage costs the most it could', async (t) => {
  const { ledger, ask } = await provider(
    t,
    1,
    () => new Response(chunk('hello') + finish() + DONE),
  );
  await (await ask()).text();
  assert.ok(ledger.total() > (4096 * MODEL.usdPerMillion.output) / 1e6);
});

void test('a refused key stops the test and its text goes nowhere', async (t) => {
  const { started, ask } = await provider(
    t,
    1,
    () => new Response(`bad key ${KEY}`, { status: 401 }),
  );
  const reply = await ask();
  assert.equal(reply.status, 401);
  assert.ok(!(await reply.text()).includes(KEY));
  assert.equal(started.stopped(), 'provider');
});

void test('a refused call costs nothing, and only the provider is blamed for it', async (t) => {
  const refused = await provider(t, 1, () => new Response('', { status: 429 }));
  assert.equal((await refused.ask()).status, 429);
  const [first] = refused.started.calls;
  assert.deepEqual(first?.paid, { least: [0, 0], most: [0, 0] });
  assert.ok(first.failed);
  const held = await provider(t, 1, (init) => {
    const text = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(new TextEncoder().encode(chunk('hello')));
        init.signal?.addEventListener('abort', () =>
          stream.error(new Error('left')),
        );
      },
    });
    return new Response(text);
  });
  await (await held.ask()).body?.cancel();
  const [left] = held.started.calls;
  assert.ok(left);
  await cliE2eUntil(
    () => Promise.resolve(left.usd),
    () => undefined,
    'the end of a call the seller left',
  );
  assert.equal(left.failed, undefined);
  assert.equal(left.hungUp, true);
});

const asked = (from: number, to: number, status: number, tool = false) => ({
  path: '/v1/responses',
  body: 'Task-1',
  startedAt: from,
  endedAt: to,
  status,
  ...(tool && { closedByTool: true }),
});
const called = (from: number, to: number, failed = false): RealCall => ({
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
  ...(failed && { failed: true }),
});
const judged = (
  requests: GatewayRequest[],
  calls: readonly RealCall[],
): readonly string[] => {
  const gateway = { requests, outside: [] };
  return realBlocking({
    gateway,
    calls,
    measured: measureRun(gateway, calls),
    stopped: null,
  });
};

void test('a refusal or a pause of Gyblos is never blamed on the provider or the tool', () => {
  const good = [asked(0, 900, 200), called(100, 800)] as const;
  assert.deepEqual(judged([good[0]], [good[1]]), []);
  const throttled = [asked(1000, 1100, 503), called(1010, 1090, true)] as const;
  assert.deepEqual(
    judged([good[0], throttled[0]], [good[1], throttled[1]]),
    [],
  );
  assert.match(
    judged(
      [good[0], throttled[0], asked(2000, 2100, 400)],
      [good[1], throttled[1]],
    ).join(),
    /Gyblos refused/,
  );
  assert.match(
    judged([good[0], asked(1000, 61_000, 0, true)], [good[1]]).join(),
    /60000 ms/,
  );
  const overlapped = [asked(1000, 1100, 503), asked(1005, 1095, 503)];
  assert.match(
    judged([good[0], ...overlapped], [good[1], throttled[1]]).join(),
    /Gyblos refused: 503/,
  );
  assert.match(
    judged(
      [good[0], asked(1000, 61_000, 200), asked(2000, 2900, 200)],
      [good[1], called(2100, 2800)],
    ).join(),
    /59300 ms/,
  );
  const left = { ...called(1010, 1090), hungUp: true as const };
  assert.match(
    judged([good[0], asked(1000, 1100, 200)], [good[1], left]).join(),
    /Gyblos cut 1 answers/,
  );
  assert.deepEqual(
    judged([good[0], asked(1000, 1100, 200, true)], [good[1], left]),
    [],
  );
  assert.match(
    judged([asked(0, 100_900, 200)], [called(100, 800)]).join(),
    /first answer/,
  );
  assert.match(judged([asked(0, 900, 0, true)], []).join(), /No question/);
});

void test('an error or a missing end inside an answer with status 200 is seen', async (t) => {
  const line = (value: object) => `data: ${JSON.stringify(value)}\n\n`;
  const text = line({ choices: [{ delta: { content: '"error": {' } }] });
  const answers: readonly (readonly [string, boolean])[] = [
    [text + DONE, true],
    [line({ type: 'response.completed' }), true],
    [line({ type: 'response.incomplete' }), true],
    [line({ type: 'message_stop' }), true],
    [text, false],
    [text + line({ error: { code: 'X' } }) + DONE, false],
    [line({ type: 'response.failed', response: {} }), false],
    [`event: error\n${line({ type: 'error', error: {} })}`, false],
  ];
  const buyer = createServer((request, response) => {
    const [body] = answers[Number(request.headers['x-case'])]!;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write(body.slice(0, 9));
    setImmediate(() => response.end(body.slice(9)));
  });
  await new Promise<void>((resolve) => buyer.listen(0, '127.0.0.1', resolve));
  t.after(() => buyer.close());
  const address = buyer.address();
  assert.ok(address && typeof address === 'object');
  const gateway = await agentGateway(
    `http://127.0.0.1:${address.port}`,
    join(await folder(t), 's'),
  );
  t.after(gateway.close);
  for (const [index, [body, whole]] of answers.entries()) {
    const reply = await fetch(`${gateway.origin}/v1/responses`, {
      method: 'POST',
      headers: { 'x-case': String(index), connection: 'close' },
      body: 'Task-1',
    });
    assert.equal(await reply.text(), body);
    assert.equal(gateway.requests[index]?.failure === undefined, whole, body);
  }
});

void test('an error of the test itself is saved without the key', async (t) => {
  const results = await folder(t);
  const said: string[] = [];
  await assert.rejects(
    realSession(
      {
        mode: REAL_MODES.CHECK,
        keyFile: await keyFile(t, `OPENROUTER_API_KEY=${KEY}`),
        results,
        request: account({ limit: 5, limit_remaining: 5 }),
        signal: new AbortController().signal,
        say: (line) => said.push(line),
      },
      () => Promise.reject(new Error(`broken ${KEY}`)),
    ),
    /error of its own/,
  );
  const saved = await readFile(join(results, 'error.txt'), 'utf8');
  assert.match(saved, /broken <key>/);
  assert.ok(!said.join('\n').includes(KEY));
});

void test('two commands never run at the same time', async (t) => {
  const results = await folder(t);
  const file = await keyFile(t, `OPENROUTER_API_KEY=${KEY}`);
  const session = (run: () => Promise<never>) =>
    realSession(
      {
        mode: REAL_MODES.CHECK,
        keyFile: file,
        results,
        request: account({ limit: 5, limit_remaining: 5 }),
        signal: new AbortController().signal,
        say: () => undefined,
      },
      run,
    );
  let second: unknown;
  await assert.rejects(
    session(async () => {
      second = await session(() => Promise.reject(new Error('second'))).catch(
        (error: unknown) => error,
      );
      throw new Error('first');
    }),
    /error of its own/,
  );
  assert.match(String(second), /already running/);
  await assert.rejects(
    session(() => Promise.reject(new Error('later'))),
    /error of its own/,
  );
});
