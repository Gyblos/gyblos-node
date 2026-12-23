import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { SELLER_DISCOVERY } from '@gyblos/config/discovery';

import { CLI_E2E_ENV } from '../support/cli-e2e-constants';
import {
  answered,
  APIS,
  delegatedKey,
  STOP_OPTIONS as OPTIONS,
  prepared,
  ROUND_TRIP_MS,
  stream,
  type Buyer,
} from '../support/cli-e2e-stop';
import { cliE2eUntil } from '../support/cli-e2e-wait';

const FREED_MS = 1000;
const BUSY_MS = 5000;
const NOTICE_MS = 3000;
const LEGACY = process.env[CLI_E2E_ENV.legacyRoot];

void test(
  'a program that stops reading pays what it received and the same question is answered next on the same channel',
  OPTIONS,
  async (t) => {
    const { host, engine, buyer, paid } = await prepared({
      [CLI_E2E_ENV.sellerMessageMs]: String(ROUND_TRIP_MS),
    });
    try {
      await buyer.start();
      answered(await buyer.ask('open'));
      const plainAt = performance.now();
      const before = await buyer.ask('before');
      const plain = performance.now() - plainAt;
      answered(before);
      const sent = host.chain.sent().length;
      const start = await paid();
      const whole = BigInt(before.payment!.approvedAtomic);
      const stop = new AbortController();
      engine.stall(true);
      await stream(buyer, 'stopped', stop.signal);
      await delay(SELLER_DISCOVERY.tickMs);
      engine.stall(false);
      const stoppedAt = performance.now();
      stop.abort();
      const after = await buyer.ask('stopped');
      const elapsed = performance.now() - stoppedAt;
      answered(after);
      t.diagnostic(
        `a plain answer took ${Math.round(plain)} ms, the one after the stop ${Math.round(elapsed)} ms`,
      );
      const stopped =
        (await paid()) - start - BigInt(after.payment!.approvedAtomic);
      t.diagnostic(`whole ${whole}, stopped ${stopped}`);
      assert.ok(stopped > 0n);
      assert.equal(host.chain.sent().length, sent);
      assert.ok(elapsed - plain < BUSY_MS, `${elapsed} after ${plain}`);
    } finally {
      await host.close();
    }
  },
);

void test(
  'stopping an answer adds less than a second to the next question',
  OPTIONS,
  async (t) => {
    const { host, engine, buyer } = await prepared({
      [CLI_E2E_ENV.sellerMessageMs]: String(ROUND_TRIP_MS),
    });
    try {
      await buyer.start();
      answered(await buyer.ask('open'));
      const extra: number[] = [];
      for (const round of ['one', 'two', 'three', 'four', 'five']) {
        const plainAt = performance.now();
        answered(await buyer.ask(`plain ${round}`));
        const plain = performance.now() - plainAt;
        const stop = new AbortController();
        engine.stall(true);
        await stream(buyer, round, stop.signal);
        engine.stall(false);
        const stoppedAt = performance.now();
        stop.abort();
        answered(await buyer.ask(round));
        const elapsed = performance.now() - stoppedAt;
        extra.push(elapsed - plain);
        t.diagnostic(
          `plain ${Math.round(plain)} ms, after a stop ${Math.round(elapsed)} ms`,
        );
      }
      const [median] = extra.sort((left, right) => left - right).slice(2);
      assert.ok(median! < FREED_MS, `${median} ms more`);
    } finally {
      await host.close();
    }
  },
);

async function together(buyer: Buyer) {
  const asked = ['one', 'two'].map((name) => {
    const stop = new AbortController();
    const reply = stream(buyer, name, stop.signal);
    void reply.catch(() => undefined);
    return { stop, reply };
  });
  const [first, second] = asked;
  const running = await Promise.race(
    asked.map((question) => question.reply.then(() => question)),
  );
  return { running, waiting: running === first ? second! : first! };
}

void test(
  'stopping one of two questions to the same seller leaves the other alone',
  OPTIONS,
  async () => {
    const { host, engine, buyer, paid } = await prepared({
      [CLI_E2E_ENV.sellerMessageMs]: String(ROUND_TRIP_MS),
    });
    try {
      await buyer.start();
      answered(await buyer.ask('before'));
      const start = await paid();
      engine.stall(true);
      const queued = await together(buyer);
      queued.waiting.stop.abort();
      await assert.rejects(queued.waiting.reply, { name: 'AbortError' });
      assert.equal(await paid(), start);
      engine.finish();
      const whole = await (await queued.running.reply).rest();
      assert.ok(whole.includes('"finish_reason":"stop"'));

      const stopped = await together(buyer);
      engine.stall(false);
      stopped.running.stop.abort();
      const other = await (await stopped.waiting.reply).rest();
      assert.ok(other.includes('"finish_reason":"stop"'));
      assert.equal((await buyer.pool()).length, 1);
    } finally {
      await host.close();
    }
  },
);

void test(
  'an agent that offers tools can stop an answer in every local API, and its key is charged only what was paid',
  OPTIONS,
  async (t) => {
    const { host, engine, buyer, paid } = await prepared();
    try {
      await buyer.start();
      const key = await delegatedKey(buyer);
      let before = 0n;
      for (const [name, ask] of APIS) {
        const stop = new AbortController();
        engine.stall(true);
        await stream(buyer, name, stop.signal, {
          ...ask(name),
          secret: key.secret,
        });
        engine.stall(false);
        stop.abort();
        const settled = await cliE2eUntil(
          async () => {
            const total = await paid();
            const [, reserved] = await key.usage();
            return total > before && reserved === '0' ? total : undefined;
          },
          () => buyer.current().finished()?.stderr,
          `${name} to charge the stopped answer`,
        );
        t.diagnostic(`${name}: ${settled - before}`);
        assert.deepEqual(await key.usage(), [String(settled), '0']);
        before = settled;
      }
      assert.equal((await buyer.pool()).length, 1);
    } finally {
      await host.close();
    }
  },
);

void test(
  'an older seller ignores the stop notice, and updating it frees the same channel',
  {
    ...OPTIONS,
    skip:
      OPTIONS.skip ||
      (LEGACY
        ? false
        : `${CLI_E2E_ENV.legacyRoot} names no older checkout with the CLI E2E harness`),
  },
  async () => {
    const { host, engine, seller, buyer } = await prepared({}, LEGACY);
    try {
      await buyer.start();
      answered(await buyer.ask('before'));
      const sent = host.chain.sent().length;
      const stop = new AbortController();
      engine.stall(true);
      await stream(buyer, 'stopped', stop.signal);
      stop.abort();
      await delay(NOTICE_MS);
      assert.equal(seller.current().finished(), undefined);
      engine.stall(false);
      assert.equal((await buyer.pool()).length, 1);
      await seller.current().stop();
      await seller.start();
      answered(await buyer.ask('after'));
      assert.equal((await buyer.pool()).length, 1);
      assert.equal(host.chain.sent().length, sent);
    } finally {
      await host.close();
    }
  },
);
