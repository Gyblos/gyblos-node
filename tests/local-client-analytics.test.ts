import assert from 'node:assert/strict';
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { chatTurn } from '@gyblos/buyer/chat-cli-turn';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { desktopAnalytics } from '@gyblos/desktop/client-analytics';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { X402Client } from '@gyblos/desktop/x402-client';
import { chatSession } from '@gyblos/node-app/buyer-chat-cli';
import { cliAnalytics } from '@gyblos/node-app/buyer-client-analytics';

import { chunk, frame, policy } from './support/desktop-stream';

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-client-timing-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = {
    GYBLOS_HOME: root,
    GYBLOS_CLI_ANALYTICS: '1',
    GYBLOS_DESKTOP_ANALYTICS: '1',
  };
  return { root, env, dir: join(root, 'analytics') };
}
const delta = (content: string) =>
  'data: ' + JSON.stringify(chunk(content)) + '\n\n';
const end = 'data: ' + JSON.stringify(chunk('', true)) + '\n\ndata: [DONE]\n\n';
const stream = (body: string) =>
  new Response(body, { headers: { 'content-type': 'text/event-stream' } });
async function play(
  analytics: ReturnType<typeof cliAnalytics>,
  body: string,
  buffered = false,
) {
  const lines = ['prompt-canary'];
  const output: string[] = [];
  let calls = 0;
  await chatSession({
    analytics,
    json: buffered,
    model: 'synthetic',
    maxTokens: 128,
    maxAtomic: '0',
    read: async () => lines.shift(),
    write: (value) => output.push(value),
    document: (value) => output.push(value),
    request: async () => {
      calls++;
      return stream(body);
    },
  });
  assert.equal(calls, 1);
  return output.join('');
}
async function checkFile(path: string, expected: unknown) {
  const raw = await readFile(path, 'utf8');
  assert.doesNotMatch(
    raw,
    /canary|Hello|synthetic|[0-9a-f]{8}-|http|operator|API key|prompt|comment|conversation/i,
  );
  assert.ok(raw.length < 4096);
  assert.deepEqual(JSON.parse(raw), expected);
  if (process.platform !== 'win32')
    assert.equal((await stat(path)).mode & 0o777, 0o600);
}

void test('local telemetry has exact, independent opt-ins and creates no path when disabled', async (t) => {
  const { root, env } = await fixture(t);
  assert.equal(cliAnalytics({ GYBLOS_HOME: root }), undefined);
  assert.equal(desktopAnalytics(root, {}), undefined);
  for (const value of ['0', 'true', 'yes', ' 1', '1 ']) {
    assert.equal(
      cliAnalytics({ ...env, GYBLOS_CLI_ANALYTICS: value }),
      undefined,
    );
    assert.equal(
      desktopAnalytics(root, { ...env, GYBLOS_DESKTOP_ANALYTICS: value }),
      undefined,
    );
  }
  const message = await play(undefined, delta('hello-canary') + end);
  assert.match(message, /hello-canary/);
  assert.deepEqual(await readdir(root), []);
});
void test('terminal writes private aggregate-only timing, excludes buffered and broken answers and stops on withdrawal', async (t) => {
  const { env, dir } = await fixture(t);
  const analytics = cliAnalytics(env);
  assert.ok(analytics);
  const message = await play(analytics, delta('answer-canary') + end);
  assert.match(message, /answer-canary/);
  await play(analytics, delta('partial-canary'));
  await play(analytics, delta('buffered-canary') + end, true);
  await analytics.flush();
  const summary = analytics.snapshot();
  assert.equal(summary.samples, 3);
  assert.equal(summary.measured, 1);
  assert.equal(summary.completed, 2);
  assert.equal(summary.interrupted, 1);
  assert.equal(summary.streamed, 2);
  assert.ok(summary.firstTextMs);
  assert.deepEqual(await readdir(dir), ['cli.json']);
  await checkFile(join(dir, 'cli.json'), summary);
  env.GYBLOS_CLI_ANALYTICS = '0';
  await play(analytics, delta('after-canary') + end);
  await analytics.flush();
  await checkFile(join(dir, 'cli.json'), summary);
});
void test('storage refusal leaves the terminal answer and call count intact', async (t) => {
  const { env, dir } = await fixture(t);
  await writeFile(dir, 'untouched');
  const analytics = cliAnalytics(env);
  assert.ok(analytics);
  const expected = await play(undefined, delta('answer') + end);
  assert.equal(await play(analytics, delta('answer') + end), expected);
  await analytics.flush();
  assert.equal(await readFile(dir, 'utf8'), 'untouched');
});
function desktop(
  analytics: ReturnType<typeof desktopAnalytics>,
  mode: 'complete' | 'cancel' | 'interrupt' | 'buffered',
) {
  const files = { read: async () => undefined, write: async () => {} };
  let posts = 0;
  const request: typeof fetch = async (_input, init) => {
    if (init?.method !== 'POST') return Response.json(policy);
    posts++;
    if (mode === 'buffered')
      return Response.json({
        ...chunk('', true),
        object: 'chat.completion',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'Hello' },
            finish_reason: 'stop',
          },
        ],
      });
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(frame(chunk('Hello')));
          if (mode === 'cancel') {
            init.signal?.addEventListener(
              'abort',
              () => controller.error(new DOMException('Stopped', 'AbortError')),
              { once: true },
            );
            return;
          }
          if (mode === 'complete') {
            controller.enqueue(frame(chunk('', true)));
            controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
          }
          controller.close();
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  };
  return {
    client: new X402Client(
      new X402Budget(files),
      request,
      SOLANA_NETWORKS.DEVNET,
      undefined,
      undefined,
      analytics,
    ),
    posts: () => posts,
  };
}
void test('desktop observes accepted deltas, cancellation and truncation without retries, and distinguishes buffered completion', async (t) => {
  const { env, dir, root } = await fixture(t);
  const analytics = desktopAnalytics(root, env);
  assert.ok(analytics);
  for (const mode of ['complete', 'cancel', 'interrupt', 'buffered'] as const) {
    const { client, posts } = desktop(analytics, mode);
    await client.connect(
      'http://127.0.0.1:8090/v1/chat/completions',
      'synthetic-local-buyer-token',
    );
    try {
      await client.authorize('0');
      const send = client.send(
        'request-canary',
        'question-canary',
        mode === 'buffered'
          ? undefined
          : (text) => {
              assert.equal(text, 'Hello');
              if (mode === 'cancel') client.stop('request-canary');
            },
      );
      if (mode === 'complete' || mode === 'buffered')
        assert.equal((await send).text, 'Hello');
      else await assert.rejects(send);
      assert.equal(posts(), 1);
    } finally {
      await client.close();
    }
  }
  await analytics.flush();
  const summary = analytics.snapshot();
  assert.equal(summary.samples, 4);
  assert.equal(summary.measured, 1);
  assert.equal(summary.completed, 2);
  assert.equal(summary.cancelled, 1);
  assert.equal(summary.interrupted, 1);
  assert.equal(summary.streamed, 3);
  assert.deepEqual(await readdir(dir), ['desktop.json']);
  await checkFile(join(dir, 'desktop.json'), summary);
});

void test('CLI notifies after delivered answer text only, isolating observer faults from reasoning and response validation', async () => {
  const output: string[] = [];
  const options = {
    prompt: 'synthetic',
    model: 'synthetic',
    maxTokens: 8,
    paid: false,
    write: (text: string) => output.push(text),
  };
  const seen: string[] = [];
  const frame = (fragment: object) =>
    'data: ' +
    JSON.stringify({ choices: [{ delta: fragment, finish_reason: null }] }) +
    '\n\n';
  const result = await chatTurn(
    {
      ...options,
      onText() {
        seen.push(output.join(''));
        throw Error('listener unavailable');
      },
    },
    async () =>
      stream(
        frame({ reasoning: 'reasoning-canary' }) +
          frame({ content: '' }) +
          frame({ content: '\x01' }) +
          delta('Hello') +
          end,
      ),
  );
  assert.equal(result.status, 'complete');
  assert.deepEqual(seen, ['Thinking: reasoning-canary\nHello']);
  assert.equal(result.status === 'complete' && result.text, '\x01Hello');
});

void test('CLI stop with a completed partial answer records cancellation and leaves the terminal status intact', async (t) => {
  const { env, dir } = await fixture(t);
  const analytics = cliAnalytics(env);
  assert.ok(analytics);
  const stop = new AbortController();
  const output: string[] = [];
  const result = await chatSession({
    analytics,
    signal: stop.signal,
    stop: () => true,
    model: 'synthetic',
    maxTokens: 128,
    maxAtomic: '0',
    read: async () => 'request-canary',
    write: (text) => {
      output.push(text);
      if (text === 'partial-canary') stop.abort();
    },
    request: async () => stream(delta('partial-canary') + end),
  });
  await analytics.flush();
  assert.equal(result, undefined);
  assert.match(output.join(''), /partial-canary/);
  assert.equal(analytics.snapshot().cancelled, 1);
  assert.equal(analytics.snapshot().firstTextMs, null);
  await checkFile(join(dir, 'cli.json'), analytics.snapshot());
});
void test('two local clients in one profile keep summaries separate and a queued write cannot survive withdrawal', async (t) => {
  const { env, root, dir } = await fixture(t);
  const cli = cliAnalytics(env);
  const app = desktopAnalytics(root, env);
  assert.ok(cli && app);
  cli.start().cancel();
  app.start().fail();
  await Promise.all([cli.flush(), app.flush()]);
  const initial = cli.snapshot();
  cli.start().fail();
  cli.withdraw();
  await cli.flush();
  assert.deepEqual((await readdir(dir)).sort(), ['cli.json', 'desktop.json']);
  assert.equal(initial.cancelled, 1);
  assert.equal(app.snapshot().failed, 1);
  await checkFile(join(dir, 'desktop.json'), app.snapshot());
  await checkFile(join(dir, 'cli.json'), initial);
  assert.equal(cli.snapshot().samples, 0);
});
