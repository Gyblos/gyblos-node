import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MONEY_CASE, type MoneyCase } from '../support/desktop-money-case';
import { moneyRuns } from '../support/desktop-money-run';

const run = moneyRuns();
const DIGITS = 1_000_000;
const amounts = (frame: string, label: string) =>
  [
    ...(new RegExp(label + ' ((?:[\\d.]+(?: \\+ | opening|, last checked)?)*)')
      .exec(frame)?.[1]
      ?.matchAll(/[\d.]+/g) ?? []),
  ].map(([digits]) => Math.round(Number(digits) * DIGITS));
const sum = (values: number[]) => values.reduce((all, one) => all + one, 0);

async function framesOf(name: MoneyCase, truth: number) {
  const { frames } = await run(name);
  assert.ok(frames.length > 0);
  for (const frame of frames) {
    const [, chat = '', billing = ''] = frame.split(' | ');
    const [total] = amounts(chat, 'Total USDC');
    assert.ok(total === undefined || total === truth, frame);
    for (const screen of [chat, billing]) {
      const available = sum(amounts(screen, 'Available USDC'));
      const inChannels = sum(amounts(screen, 'USDC in open channels'));
      assert.ok(available + inChannels <= truth, frame);
    }
  }
  return frames;
}

void test('a returned deposit that pays for a new channel is one amount on every screen', async () => {
  const frames = await framesOf(MONEY_CASE.RETURNED, 1_987_885);
  assert.ok(
    frames.some((frame) =>
      /Total USDC 1\.987885 .*Available USDC 0\.988183 .*USDC in open channels 0\.999702 /.test(
        frame,
      ),
    ),
    frames.join('\n'),
  );
  assert.match(
    frames.at(-1)!,
    /^0\.00 USDC .*Total USDC 1\.987885 .*Available USDC 0\.00 .*USDC in open channels 1\.987885 /,
  );
});

void test('a deposit returned before the app started is counted once', async () => {
  const frames = await framesOf(MONEY_CASE.RETURNED_BEFORE_START, 1_987_885);
  assert.match(
    frames[0]!,
    /^0\.98 USDC .*Total USDC 1\.987885 .*Available USDC 0\.988183 .*USDC in open channels 0\.999702 /,
  );
  assert.match(frames.at(-1)!, /Total USDC 1\.987885 /);
});

void test('a returned deposit the app never records stays counted once', async () => {
  const frames = await framesOf(MONEY_CASE.RETURNED_LATE, 1_987_885);
  assert.match(
    frames.at(-1)!,
    /Total USDC 1\.987885 .*USDC in open channels 0\.999702 /,
  );
});

void test('a recharge that landed before the app recorded it keeps Total', async () => {
  const frames = await framesOf(MONEY_CASE.RECHARGE_LANDED, 1_500_000);
  assert.match(
    frames.at(-1)!,
    /Total USDC 1\.50 .*Available USDC 0\.50 .*USDC in open channels 1\.00 /,
  );
});
