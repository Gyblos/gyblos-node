import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { CLI_E2E_ENV } from '../support/cli-e2e-constants';
import {
  answered,
  APIS,
  delegatedKey,
  STOP_OPTIONS as OPTIONS,
  prepared,
  READ_MS,
  ROUND_TRIP_MS,
  stream,
} from '../support/cli-e2e-stop';
import { cliE2eUntil } from '../support/cli-e2e-wait';

const FREED_MS = 1000;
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
      assert.ok(elapsed - plain < FREED_MS, `${elapsed} after ${plain}`);
    } finally {
      await host.close();
    }
  },
);

void test(
  'stopping one of two questions to the same seller leaves the other alone',
  OPTIONS,
  async () => {
    const { host, engine, buyer, paid } = await prepared();
    try {
      await buyer.start();
      answered(await buyer.ask('before'));
      const start = await paid();
      engine.stall(true);
      const first = await stream(buyer, 'first', AbortSignal.timeout(READ_MS));
      const queued = new AbortController();
      const second = stream(buyer, 'second', queued.signal).catch(
        (error: unknown) => error,
      );
      await delay(ROUND_TRIP_MS);
      queued.abort();
      assert.ok((await second) instanceof Error);
      assert.equal(await paid(), start);
      engine.stall(false);
      const third = buyer.ask('third');
      engine.finish();
      assert.ok((await first.rest()).includes('"finish_reason":"stop"'));
      answered(await third);

      engine.stall(true);
      const stop = new AbortController();
      await stream(buyer, 'fourth', stop.signal);
      const waiting = buyer.ask('fifth');
      await delay(ROUND_TRIP_MS);
      engine.stall(false);
      stop.abort();
      answered(await waiting);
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
