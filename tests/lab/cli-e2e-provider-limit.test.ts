import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { HTTP_STATUS } from '@gyblos/config';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { cliE2eQuestions } from '../support/cli-e2e-ask';
import { chatAnswerCount, chatQuestions } from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eHost } from '../support/cli-e2e-host';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import { cliE2eStart } from '../support/cli-e2e-process';
import { CLI_E2E_SLOW, cliE2eSlow } from '../support/cli-e2e-slow';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { contractCompletion, startFakeOpenAi } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const TOPIC = 'synthetic topic';
const PAUSES_MS = 2_000 + 5_000 + 15_000;
const LONGEST_MS = 50_000;
const ANSWER_MS = 90_000;
const ANSWERS = 3n;
const UNSERVED = "The seller can't serve this request. You were not charged.";
const STOPPED = 'Stopped. Nothing was charged.';
const INTO_PAUSE_MS = 2_000;
const DOUBT = /may have been sent|reconcile/iu;

async function limitedProvider() {
  let limited = 0;
  let down = false;
  let questions = 0;
  const engine = await startFakeOpenAi((response) => {
    const asked = engine.seen.at(-1)!.body.includes(TOPIC);
    if (asked) questions++;
    const refused = down || (asked && limited > 0);
    if (asked && limited > 0) limited--;
    contractCompletion(refused ? 'status-429' : 'ok')(response);
  });
  return {
    engine,
    limit: (refusals: number) => void (limited = refusals),
    fail: (value: boolean) => void (down = value),
    questions: () => questions,
  };
}

async function timed<T>(work: Promise<T>) {
  const started = performance.now();
  const value = await work;
  return { value, ms: performance.now() - started };
}

void test(
  'a question that the provider of the seller refuses three times is answered and paid once, and one that it always refuses ends uncharged and leaves the channel in use',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: 2 * CLI_E2E.caseMs },
  async (t) => {
    const host = await cliE2eHost();
    try {
      const provider = await limitedProvider();
      const seller = await host.seller(
        undefined,
        undefined,
        undefined,
        undefined,
        { engine: provider.engine },
      );
      const buyer = await host.buyer([seller]);
      const funded = await buyer.balance();
      cliE2eSlow(host);
      await buyer.start();
      const { ask } = cliE2eQuestions(buyer, ANSWER_MS);
      assert.equal((await ask(`${TOPIC}: first`)).status, HTTP_STATUS.ok);
      const deposits = host.chain.sent().length;

      provider.limit(3);
      const before = provider.questions();
      const limited = await timed(ask(`${TOPIC}: limited`));
      assert.equal(limited.value.status, HTTP_STATUS.ok);
      assert.equal(provider.questions() - before, 4);
      assert.ok(limited.ms >= PAUSES_MS, `${limited.ms} ms`);

      provider.fail(true);
      const refused = await timed(ask(`${TOPIC}: refused`));
      assert.deepEqual(refused.value, {
        status: HTTP_STATUS.serviceUnavailable,
        error: PAID_EXECUTION_CODES.ENGINE,
        neverSent: false,
      });
      assert.ok(
        refused.ms >= PAUSES_MS && refused.ms < LONGEST_MS,
        `${refused.ms} ms`,
      );
      t.diagnostic(
        `answered after ${Math.round(limited.ms)} ms; ended after ${Math.round(refused.ms)} ms`,
      );

      provider.fail(false);
      const reply = await cliE2eUntil(
        async () => {
          const next = await ask(`${TOPIC}: next`);
          return next.error === undefined ? next : undefined;
        },
        () => buyer.current().finished()?.stderr,
        'an answer once the provider is back',
      );
      assert.equal(reply.status, HTTP_STATUS.ok);
      assert.equal(host.chain.sent().length, deposits);
      assertCliE2eMoney(await cliE2eMoney(host, buyer), {
        funded,
        charged: CLI_E2E_SLOW.charge * ANSWERS,
      });
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'gyblos buyer chat asks again by itself when the provider refuses once, and says that nothing was charged when it always refuses or the person stops',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: 2 * CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const provider = await limitedProvider();
      const seller = await host.seller(
        undefined,
        undefined,
        undefined,
        undefined,
        { engine: provider.engine },
      );
      const buyer = await host.buyer([seller]);
      const funded = await buyer.balance();
      cliE2eSlow(host);
      const chat = () =>
        buyer.run(['buyer', 'chat'], chatQuestions(`${TOPIC}: chat`));

      provider.limit(1);
      const answered = await chat();
      assert.equal(chatAnswerCount(answered.stdout), 1, answered.stdout);
      assert.equal(provider.questions(), 2);

      provider.limit(Infinity);
      const refused = await chat();
      assert.equal(chatAnswerCount(refused.stdout), 0);
      assert.ok(refused.stdout.includes(UNSERVED), refused.stdout);
      assert.doesNotMatch(refused.stdout + refused.stderr, DOUBT);

      const before = provider.questions();
      const [question] = chatQuestions(`${TOPIC}: stopped`);
      assert.ok(question);
      const waiting = cliE2eStart(['buyer', 'chat'], {
        cwd: buyer.home.root,
        env: buyer.env,
        answers: [question],
      });
      await cliE2eUntil(
        async () => provider.questions() - before === 3 || undefined,
        () => waiting.finished()?.stderr,
        'the pause of 15 seconds',
      );
      await delay(INTO_PAUSE_MS);
      const stopped = await waiting.stop('SIGINT');
      assert.ok(stopped.stdout.includes(STOPPED), stopped.stdout);
      assert.doesNotMatch(stopped.stdout + stopped.stderr, DOUBT);
      assert.equal(provider.questions() - before, 3);
      assertCliE2eMoney(await cliE2eMoney(host, buyer), {
        funded,
        charged: CLI_E2E_SLOW.charge,
      });
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
