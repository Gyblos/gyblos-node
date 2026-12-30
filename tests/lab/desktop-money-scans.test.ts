import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MONEY_CASE, type MoneyCase } from '../support/desktop-money-case';
import { moneyRuns } from '../support/desktop-money-run';

const run = moneyRuns();

async function scansOf(name: MoneyCase, totals: string[]) {
  const { watched, quiet, listed, reads, frames } = await run(name);
  assert.ok(typeof listed === 'number' && listed > 0);
  assert.ok(typeof watched === 'number' && typeof quiet === 'number');
  for (const frame of frames) {
    const total = /Total USDC ([\d.]+)/.exec(frame)?.[1];
    assert.ok(total === undefined || totals.includes(total), frame);
  }
  return { during: watched, all: quiet, last: frames.at(-1)! };
}

void test('a question on an open channel scans the wallet once, after it ends', async () => {
  const { during, all, last } = await scansOf(MONEY_CASE.SCANS_QUESTION, [
    '3.00',
    '2.98',
  ]);
  assert.deepEqual([during, all], [0, 1]);
  assert.match(last, /Total USDC 2\.98 .*USDC in open channels 0\.98/);
});

void test('a question that opens a channel scans the wallet once, after it ends', async () => {
  const { during, all, last } = await scansOf(MONEY_CASE.SCANS_OPENING, [
    '2.00',
    '1.98',
  ]);
  assert.deepEqual([during, all], [0, 1]);
  assert.match(last, /Total USDC 1\.98 .*USDC in open channels 0\.98/);
});

void test('a minute of an opening that changes nothing does not scan the wallet', async () => {
  const { all, last } = await scansOf(MONEY_CASE.SCANS_OPENING_MINUTE, [
    '2.00',
  ]);
  assert.equal(all, 0);
  assert.match(last, /Total USDC 2\.00 .*1\.00 opening/);
});

void test('an idle minute with Billing open scans the wallet at most once', async () => {
  const { all, last } = await scansOf(MONEY_CASE.SCANS_IDLE_MINUTE, ['3.00']);
  assert.ok(all <= 1, String(all));
  assert.match(last, /Total USDC 3\.00 /);
});
