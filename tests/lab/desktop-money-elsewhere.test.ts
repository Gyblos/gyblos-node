import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MONEY_CASE } from '../support/desktop-money-case';
import { moneyRuns } from '../support/desktop-money-run';

const run = moneyRuns();

void test('Total includes the channel another app opened with the same wallet', async () => {
  const { frames } = await run(MONEY_CASE.ELSEWHERE);
  assert.match(
    frames.at(-1)!,
    /Total USDC 1\.987503 .*Available USDC 0\.00 .*USDC in open channels 1\.987503/,
  );
});

void test('Total is unknown, never lower, while the wallet channels cannot be read', async () => {
  const { frames } = await run(MONEY_CASE.ELSEWHERE_UNREAD);
  assert.match(
    frames.at(-1)!,
    /Total USDC Unknown .*USDC in open channels Unknown/,
  );
  assert.match(frames.at(-1)!, /Available USDC 1\.00 /);
});

void test('one missed read of the wallet channels keeps Total while the balance is the same', async () => {
  const { frames } = await run(MONEY_CASE.ELSEWHERE_MISSED);
  assert.match(frames.at(-1)!, /Total USDC 1\.987503 /);
});

void test('a refund from the other app moves to Available and is never counted twice', async () => {
  const { frames } = await run(MONEY_CASE.ELSEWHERE_REFUND);
  assert.doesNotMatch(frames.join('\n'), /2\.975/);
  assert.match(
    frames.at(-1)!,
    /Total USDC 1\.987503 .*Available USDC 0\.988226 .*USDC in open channels 0\.999277/,
  );
});
