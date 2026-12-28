import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { CLI_E2E_ENV } from '../support/cli-e2e-constants';
import {
  answered,
  delegatedKey,
  prepared,
  ROUND_TRIP_MS,
  STOP_OPTIONS,
  stream,
} from '../support/cli-e2e-stop';
import { cliE2eUntil } from '../support/cli-e2e-wait';

const SLOW_SELLER = { [CLI_E2E_ENV.sellerMessageMs]: String(ROUND_TRIP_MS) };
const CUTS_MS = [0, 5, 10, 15, 20, 30, 40, 60];

void test(
  'a program with an API key that leaves before its question is sent never blocks the next one',
  STOP_OPTIONS,
  async (t) => {
    const { host, buyer, paid } = await prepared(SLOW_SELLER);
    try {
      await buyer.start();
      const key = await delegatedKey(buyer);
      const ask = async (content: string, signal: AbortSignal) =>
        (await stream(buyer, content, signal, { secret: key.secret })).rest();
      const whole = () => AbortSignal.timeout(STOP_OPTIONS.timeout);
      await ask('open', whole());
      for (const ms of CUTS_MS) {
        const stop = new AbortController();
        const cut = ask(`cut after ${ms}`, stop.signal).then(
          () => true,
          () => true,
        );
        await cliE2eUntil(
          async () => (await key.usage())[1] !== '0' || undefined,
          () => buyer.current().finished()?.stderr,
          'the key to have money reserved',
        );
        await delay(ms);
        stop.abort();
        await cut;
        answered(await buyer.ask(`the owner after ${ms}`));
        await ask(`the key after ${ms}`, whole());
        await cliE2eUntil(
          async () => (await key.usage())[1] === '0' || undefined,
          () => buyer.current().finished()?.stderr,
          `the key to have nothing reserved after ${ms}`,
        );
      }
      t.diagnostic(`the key and its owner paid ${await paid()}`);
      assert.equal((await buyer.pool()).length, 1);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a program that leaves as the deposit is on its way does not keep the next question waiting for it',
  STOP_OPTIONS,
  async (t) => {
    const { host, buyer } = await prepared(SLOW_SELLER);
    try {
      await buyer.start();
      const stop = new AbortController();
      const cut = stream(buyer, 'cut', stop.signal);
      void cut.catch(() => undefined);
      await cliE2eUntil(
        async () => (await buyer.pool())[0]?.stored?.openingPending,
        () => buyer.current().finished()?.stderr,
        'the deposit to leave',
      );
      await delay(ROUND_TRIP_MS);
      stop.abort();
      await assert.rejects(cut, { name: 'AbortError' });
      const askedAt = performance.now();
      answered(await buyer.ask('next'));
      t.diagnostic(
        `answered after ${Math.round(performance.now() - askedAt)} ms`,
      );
      const channels = await buyer.pool();
      assert.equal(channels.length, 1);
      assert.equal(channels[0]?.stored?.openingPending, undefined);
    } finally {
      await host.close();
    }
  },
);
