import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { request as httpRequest } from 'node:http';
import test, { type TestContext } from 'node:test';

import { busyWait } from '@gyblos/buyer/busy-wait';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import type { RoutedModel } from '@gyblos/buyer/model-routes';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { BUYER_LIMITS, DEVNET, DEVNET_USDC, ROUTES } from '@gyblos/config';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';

import { batchDeferred } from './support/batch-deferred';
import { OPERATOR_TOKEN } from './support/buyer-http-auth';

const PER_KEY = 16;
const TOTAL = 32;
const WAIT_MS = 600_000;
const ANSWER_MS = 1000;
const MODEL = 'synthetic';
const scope = {
  network: DEVNET,
  mint: DEVNET_USDC,
  payer: '11111111111111111111111111111111',
};

const realTimeout = setTimeout;
const abandoned = (signal: AbortSignal) =>
  new Promise<never>((_resolve, reject) =>
    signal.addEventListener('abort', () => reject(new Error('left'))),
  );

type Work = (
  signal: AbortSignal,
  model: RoutedModel | undefined,
) => Promise<void>;

async function line(t: TestContext, keyCount = 1, requestMs = 60_000) {
  const keys = await createBuyerApiKeys({
    scope,
    files: { read: async () => undefined, write: async () => {} },
  });
  const secrets: string[] = [];
  for (let index = 0; index < keyCount; index++)
    secrets.push((await keys.create(`key ${index}`, '100')).secret);
  const started: string[] = [];
  const finish = new Map<string, () => void>();
  const work = new Map<string, Work>();
  let running = 0;
  let most = 0;
  const host = await startFreeBuyerHttp(
    async (input, signal, _delta, model, permission) => {
      const name = input.messages[0]!.content;
      await permission?.reserve({
        maxAtomic: '0',
        requestId: name,
        requestDigest: 'a'.repeat(64),
        sellerNodeId: 'b'.repeat(64),
      });
      started.push(name);
      most = Math.max(most, ++running);
      const done = batchDeferred<void>();
      finish.set(name, () => done.resolve());
      try {
        await (work.get(name)?.(signal, model) ??
          Promise.race([done.promise, abandoned(signal)]));
      } finally {
        running--;
      }
      return {
        text: name,
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: ENGINE_DONE_REASONS.STOP,
      };
    },
    {
      selection: { modelId: MODEL, variant: null, quantization: null },
      maxTokens: 10,
    },
    {
      port: 0,
      requestMs,
      token: OPERATOR_TOKEN,
      apiKeys: keys,
      classify: classifyPaidError,
    },
  );
  t.after(() => host.close());
  let received = 0;
  const arrival = () => void received++;
  const arrivals = channel('http.server.request.start');
  arrivals.subscribe(arrival);
  t.after(() => arrivals.unsubscribe(arrival));
  const settle = () => new Promise<void>((resolve) => realTimeout(resolve, 15));
  function ask(name: string, key = secrets[0]!) {
    const answer = batchDeferred<{ status: number; body: string }>();
    const call = httpRequest(new URL(ROUTES.inference, host.url), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${key}`,
      },
    });
    const seen = { status: 0 };
    call.on('response', (response) => {
      seen.status = response.statusCode ?? 0;
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => (body += chunk));
      response.on('end', () => answer.resolve({ status: seen.status, body }));
    });
    call.on('error', () => answer.resolve({ status: 0, body: '' }));
    call.end(
      JSON.stringify({
        model: MODEL,
        messages: [{ role: FREE_CHAT_ROLES.USER, content: name }],
      }),
    );
    return { answer: answer.promise, call, seen };
  }
  async function askInOrder(names: string[], key?: string) {
    const asked = [];
    for (const name of names) {
      const before = received;
      asked.push(ask(name, key));
      while (received === before) await settle();
      await settle();
    }
    return asked;
  }
  const pass = async (ms: number) => {
    t.mock.timers.tick(ms);
    await settle();
  };
  const end = async (name: string) => {
    finish.get(name)?.();
    await settle();
  };
  return {
    ask,
    askInOrder,
    end,
    most: () => most,
    pass,
    secrets,
    settle,
    started,
    work,
  };
}
function timedLine(t: TestContext, requestMs = ANSWER_MS) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.mock.method(performance, 'now', () => Date.now());
  return line(t, 1, requestMs);
}
const names = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${prefix}${index}`);

void test('six questions of one key at once are all answered, two at a time', async (t) => {
  const buyer = await line(t);
  const all = names('a', 6);
  const asked = await buyer.askInOrder(all);
  assert.deepEqual(buyer.started, all.slice(0, 2));
  for (const name of all) await buyer.end(name);
  for (const { answer } of asked) assert.equal((await answer).status, 200);
  assert.deepEqual(buyer.started, all);
  assert.equal(buyer.most(), BUYER_LIMITS.maxConcurrent);
});

void test('one key holds 16 questions and all the keys 32; the next one gets 429', async (t) => {
  const buyer = await line(t, 3);
  const [first, second, third] = buyer.secrets;
  const held = await buyer.askInOrder(names('a', PER_KEY), first);
  const over = buyer.ask('one too many', first);
  const refused = await over.answer;
  assert.equal(refused.status, 429);
  assert.match(refused.body, /FREE_BUYER_BUSY/u);
  held.push(...(await buyer.askInOrder(names('b', PER_KEY), second)));
  assert.equal(held.length, TOTAL);
  assert.equal((await buyer.ask('full', third).answer).status, 429);
  assert.ok(held.every(({ seen }) => seen.status === 0));
  await buyer.end('a0');
  assert.equal((await held[0]!.answer).status, 200);
  const [entered] = await buyer.askInOrder(['c0'], third);
  assert.equal(entered!.seen.status, 0);
  for (const { call } of [...held, entered!]) call.destroy();
});

void test('a key with one question does not wait behind all the questions of another key', async (t) => {
  const buyer = await line(t, 2);
  const [busy, quiet] = buyer.secrets;
  await buyer.askInOrder(names('a', 6), busy);
  await buyer.askInOrder(['b0'], quiet);
  await buyer.askInOrder(['owner'], OPERATOR_TOKEN);
  for (let index = 0; index < 8; index++)
    await buyer.end(buyer.started[index]!);
  assert.deepEqual(buyer.started, [
    'a0',
    'a1',
    'a2',
    'b0',
    'owner',
    'a3',
    'a4',
    'a5',
  ]);
});

void test('the time in the line is not taken from the answer', async (t) => {
  const buyer = await timedLine(t);
  const [, , waiting] = await buyer.askInOrder(['a0', 'a1', 'a2']);
  await buyer.pass(ANSWER_MS - 1);
  await buyer.end('a0');
  await buyer.pass(ANSWER_MS - 1);
  assert.equal(waiting!.seen.status, 0);
  await buyer.end('a2');
  assert.equal((await waiting!.answer).status, 200);
});

void test('a question can wait ten minutes in the line, and then it is an unsent 504', async (t) => {
  const buyer = await timedLine(t);
  const keepRunning: Work = (signal, model) =>
    new Promise((resolve, reject) => {
      const beat = () => {
        model?.progress?.();
        timer = setTimeout(beat, ANSWER_MS / 2);
      };
      let timer = setTimeout(beat, ANSWER_MS / 2);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(new Error('left'));
      });
    });
  buyer.work.set('a0', keepRunning);
  buyer.work.set('a1', keepRunning);
  const [first, second, waiting] = await buyer.askInOrder(['a0', 'a1', 'a2']);
  for (
    let passed = 0;
    passed < WAIT_MS - ANSWER_MS / 2;
    passed += ANSWER_MS / 2
  )
    t.mock.timers.tick(ANSWER_MS / 2);
  await buyer.settle();
  assert.equal(waiting!.seen.status, 0);
  await buyer.pass(ANSWER_MS / 2);
  const expired = await waiting!.answer;
  assert.equal(expired.status, 504);
  assert.equal(
    JSON.parse(expired.body).error[BUYER_API.NEVER_SENT_FIELD],
    true,
  );
  assert.deepEqual(buyer.started, ['a0', 'a1']);
  assert.deepEqual([first!.seen.status, second!.seen.status], [0, 0]);
  first!.call.destroy();
  second!.call.destroy();
  await Promise.all([first!.answer, second!.answer]);
  await buyer.settle();
});

void test('the ten minutes count the line and the wait at a seller together', async (t) => {
  const buyer = await timedLine(t);
  buyer.work.set('a2', (signal, model) => {
    model?.dispatch?.hold?.();
    return abandoned(signal);
  });
  const [, , waiting] = await buyer.askInOrder(['a0', 'a1', 'a2']);
  await buyer.pass(ANSWER_MS - 1);
  await buyer.end('a0');
  await buyer.end('a1');
  assert.deepEqual(buyer.started, ['a0', 'a1', 'a2']);
  await buyer.pass(WAIT_MS - ANSWER_MS);
  assert.equal(waiting!.seen.status, 0);
  await buyer.pass(1);
  const expired = await waiting!.answer;
  assert.equal(expired.status, 504);
  assert.equal(
    JSON.parse(expired.body).error[BUYER_API.NEVER_SENT_FIELD],
    true,
  );
});

const LIMIT_MS = 42_000;
const LIMITED = 'SELLER_RATE_LIMITED';
const limitedOnce: Work = async (signal, model) => {
  const cooldownUntil = Date.now() + LIMIT_MS;
  const limited = new FreeSelectionFailure(
    { ok: false, code: LIMITED, cooldownUntil },
    cooldownUntil,
  );
  const renewal = listingRenewal(
    undefined,
    busyWait(parseBuyerRoutingPolicy(undefined), {
      pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      allowance: model?.dispatch?.allowance,
    }),
  );
  renewal.wait.limited(LIMIT_MS);
  if (!(await renewal.turn(limited, signal))) throw limited;
};
async function limitedAfter(t: TestContext, lineMs: number) {
  const buyer = await timedLine(t, WAIT_MS * 2);
  buyer.work.set('a2', limitedOnce);
  const [, , waiting] = await buyer.askInOrder(['a0', 'a1', 'a2']);
  await buyer.pass(lineMs);
  await buyer.end('a0');
  await buyer.end('a1');
  assert.deepEqual(buyer.started, ['a0', 'a1', 'a2']);
  return { buyer, waiting: waiting! };
}

void test("a seller's limit per minute is waited after the line while both fit in ten minutes", async (t) => {
  const { buyer, waiting } = await limitedAfter(t, WAIT_MS - LIMIT_MS - 1);
  await buyer.pass(LIMIT_MS - 1);
  assert.equal(waiting.seen.status, 0);
  await buyer.pass(1);
  assert.equal((await waiting.answer).status, 200);
});

void test('a limit per minute that does not fit in the ten minutes is told at once', async (t) => {
  const { waiting } = await limitedAfter(t, WAIT_MS - LIMIT_MS);
  await new Promise((resolve) => realTimeout(resolve, 50));
  assert.equal(waiting.seen.status, 429);
  const refused = await waiting.answer;
  assert.match(refused.body, /Ask again in 42 s\./u);
  assert.match(refused.body, new RegExp(LIMITED, 'u'));
});

void test("the wait for a seller's limit is taken from the ten minutes of the line", async (t) => {
  const buyer = await timedLine(t, WAIT_MS * 2);
  buyer.work.set('a0', async (signal, model) => {
    await limitedOnce(signal, model);
    model?.dispatch?.hold?.();
    return abandoned(signal);
  });
  const [waiting] = await buyer.askInOrder(['a0']);
  await buyer.pass(LIMIT_MS);
  await buyer.pass(WAIT_MS - LIMIT_MS - 1);
  assert.equal(waiting!.seen.status, 0);
  await buyer.pass(1);
  await new Promise((resolve) => realTimeout(resolve, 50));
  assert.equal(waiting!.seen.status, 504);
});

void test('a question that was already sent is never told as unsent when a later wait expires', async (t) => {
  const buyer = await timedLine(t, WAIT_MS * 2);
  buyer.work.set('a0', async (signal, model) => {
    model!.dispatch!.dispatched = true;
    model!.dispatch!.hold!();
    return abandoned(signal);
  });
  const [sent] = await buyer.askInOrder(['a0']);
  await buyer.pass(WAIT_MS);
  const expired = await sent!.answer;
  assert.equal(expired.status, 504);
  assert.equal(
    JSON.parse(expired.body).error[BUYER_API.NEVER_SENT_FIELD],
    false,
  );
});

void test('a question that is cancelled in the line gives its place back and is never sent', async (t) => {
  const buyer = await line(t);
  const all = names('a', PER_KEY);
  const held = await buyer.askInOrder(all);
  assert.equal((await buyer.ask('full').answer).status, 429);
  held[5]!.call.destroy();
  await held[5]!.answer;
  await buyer.settle();
  const [entered] = await buyer.askInOrder(['late']);
  assert.equal(entered!.seen.status, 0);
  const expected = [...all.filter((name) => name !== 'a5'), 'late'];
  for (const name of expected) await buyer.end(name);
  assert.deepEqual(buyer.started, expected);
  assert.equal((await entered!.answer).status, 200);
});
