import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MONEY_CASE, type MoneyCase } from '../support/desktop-money-case';
import { moneyRuns } from '../support/desktop-money-run';

const run = moneyRuns();
const LISTS_OF_AN_OPENING = 13;

async function framesOf(name: MoneyCase) {
  const { frames, listed } = await run(name);
  assert.ok(typeof listed === 'number');
  const seen = frames.map((frame) => {
    const [second, scans, sols, reads, ...shown] = frame.split(' | ');
    return {
      second: Number(second),
      scans: Number(scans),
      sols: Number(sols),
      reads: Number(reads),
      text: shown.join(' '),
      total: /Total USDC ([\d.]+)/.exec(shown.join(' '))?.[1],
    };
  });
  const at = (second: number) =>
    seen.filter((frame) => frame.second <= second).at(-1)!;
  const known = (after: number, total: string) =>
    seen.find((frame) => frame.second >= after && frame.total === total)
      ?.second ?? Infinity;
  return { seen, at, known, listed, last: seen.at(-1)! };
}

void test('a question sent after an idle minute scans nothing until it ends', async () => {
  const { at, last } = await framesOf(MONEY_CASE.ASK_IDLE);
  assert.equal(at(139).scans, 0);
  assert.equal(at(139).sols, 0);
  assert.equal(last.scans, 1);
  assert.equal(last.total, '2.98');
});

void test('a question refused by its check releases the scan it held back', async () => {
  const { last } = await framesOf(MONEY_CASE.ASK_REFUSED);
  assert.equal(last.scans, 1);
  assert.equal(last.total, '3.00');
});

void test('a balance that changes during an answer is scanned once and Total comes back at once', async () => {
  const { at, known, last } = await framesOf(MONEY_CASE.ASK_BALANCE);
  assert.ok(known(20, '3.70') < 40, String(known(20, '3.70')));
  assert.equal(at(329).scans, 1);
  assert.equal(last.scans, 2);
  assert.equal(last.total, '3.68');
});

void test('a balance that changes before the first text waits for that text to be scanned', async () => {
  const { at, known } = await framesOf(MONEY_CASE.ASK_EARLY_BALANCE);
  assert.equal(at(39).scans, 0);
  assert.ok(known(40, '3.70') < 60, String(known(40, '3.70')));
  assert.equal(at(329).scans, 1);
});

void test('a channel that a question opens stops opening when the journal says it is open', async () => {
  const { seen, at, listed, last } = await framesOf(MONEY_CASE.ASK_OPENS);
  assert.match(at(29).text, /1\.00 opening/);
  assert.match(
    at(60).text,
    /Available USDC 1\.00 USDC in open channels 1\.00$/,
  );
  for (const { total, second } of seen)
    assert.ok(total === '2.00' || second >= 330, String(second));
  assert.deepEqual([at(329).scans, at(329).sols], [0, 0]);
  assert.ok(listed <= LISTS_OF_AN_OPENING, String(listed));
  assert.equal(last.total, '1.98');
});

void test('Refresh recovers at once from a refused scan', async () => {
  const { known } = await framesOf(MONEY_CASE.ASK_REFRESH);
  assert.ok(known(90, '3.70') < 105, String(known(90, '3.70')));
});

void test('a refused scan read again is not one more failure', async () => {
  const { known } = await framesOf(MONEY_CASE.ASK_FAILED_SCANS);
  assert.ok(known(95, '3.00') < 200, String(known(95, '3.00')));
});

void test('a top-up equal to an open channel shows its Total at once', async () => {
  const { known } = await framesOf(MONEY_CASE.ASK_EQUAL_TOP_UP);
  assert.ok(known(5, '4.00') < 25, String(known(5, '4.00')));
});

void test('money from outside equal to a pending refund is told apart soon after one refused scan', async () => {
  const { known, last } = await framesOf(MONEY_CASE.ASK_OUTSIDE_EQUAL);
  assert.ok(known(19, '3.96') < 45, String(known(19, '3.96')));
  assert.equal(last.total, '3.96');
});

void test('one refused scan during an answer is asked again before the answer ends', async () => {
  const { at, known } = await framesOf(MONEY_CASE.ASK_SCAN_FAILS);
  assert.ok(known(20, '3.70') < 45, String(known(20, '3.70')));
  assert.equal(at(329).scans, 2);
});

void test('a channel that an API key opens leaves Available without waiting for the next watched balance', async () => {
  const { seen, at, last } = await framesOf(MONEY_CASE.ASK_KEY_OPENS);
  assert.match(at(18).text, /Available USDC 1\.00 .*1\.00 opening/);
  assert.match(at(45).text, /Available USDC 1\.00 .*open channels 1\.00$/);
  assert.ok(seen.every(({ total }) => !total || total === '2.00'));
  assert.ok(last.reads <= 4, String(last.reads));
});

void test('a channel that Auto opens during a question shows its opening and reads no balance for it', async () => {
  const { seen, at } = await framesOf(MONEY_CASE.ASK_AUTO_OPENS);
  assert.match(at(27).text, /Available USDC 1\.00 .*1\.00 opening/);
  assert.match(at(45).text, /open channels 1\.00$/);
  assert.ok(seen.every(({ total }) => !total || total === '2.00'));
  assert.equal(at(49).scans, 0);
  assert.equal(at(49).reads, at(8).reads);
});

void test('money the journal cannot explain is being checked until the first text, never unknown', async () => {
  const { seen, at, known } = await framesOf(MONEY_CASE.ASK_REPLACED);
  assert.match(at(35).text, /Checking/);
  assert.equal(at(39).scans, 0);
  assert.ok(known(40, '3.00') < 50, String(known(40, '3.00')));
  assert.ok(seen.every(({ text }) => !text.includes('Unknown')));
});

void test('the only deposit moved from seller to seller keeps its Total through every question', async () => {
  const { seen } = await framesOf(MONEY_CASE.ASK_SWITCHES);
  const paidAt = [75, 175, 275];
  for (const { second, total, text } of seen) {
    const paid = paidAt.filter((charged) => second >= charged).length;
    const totals = [paid, paid - 1].map((n) => (1 - n * 0.02).toFixed(2));
    const charging = paidAt.some((at) => second >= at && second <= at + 5);
    assert.ok(
      total === totals[0] || (charging && (!total || total === totals[1])),
      second + ' ' + text,
    );
    assert.doesNotMatch(text, /Unknown/, String(second));
  }
  assert.equal(seen.at(-1)?.total, '0.94');
});
