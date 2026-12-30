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

void test('a recharge by the other app is never counted twice', async () => {
  const { frames } = await run(MONEY_CASE.ELSEWHERE_RECHARGE);
  assert.doesNotMatch(frames.join('\n'), /Total USDC 3\./);
  assert.match(
    frames.at(-1)!,
    /Total USDC 2\.50 .*Available USDC 1\.00 .*USDC in open channels 1\.50/,
  );
});

void test('channels found after a first failed read are not taken for a refund on its way', async () => {
  const { frames } = await run(MONEY_CASE.ELSEWHERE_FIRST_FAILS);
  assert.match(frames.at(-1)!, /Total USDC 3\.00 /);
});

void test('a search behind the balance never counts a refund and its old channel', async () => {
  const { frames } = await run(MONEY_CASE.ELSEWHERE_SEARCH_BEHIND);
  assert.doesNotMatch(frames.join('\n'), /Total USDC 2\.9/);
  assert.match(
    frames.at(-1)!,
    /Total USDC 1\.937503 .*Available USDC 0\.938226 .*USDC in open channels 0\.999277/,
  );
});

void test('a balance behind the search never counts a deposit and its new channel', async () => {
  const { frames } = await run(MONEY_CASE.ELSEWHERE_BALANCE_BEHIND);
  assert.doesNotMatch(frames.join('\n'), /Total USDC 3\./);
  assert.match(
    frames.at(-1)!,
    /Total USDC 2\.00 .*Available USDC 1\.00 .*USDC in open channels 1\.00/,
  );
});

void test('a top-up equal to what the other app holds is not taken for its refund', async () => {
  const { frames } = await run(MONEY_CASE.ELSEWHERE_EQUAL_TOP_UP);
  assert.match(frames.at(-1)!, /Total USDC 4\.00 /);
});

void test('another wallet never shows the channels of the previous one', async () => {
  for (const name of [
    MONEY_CASE.ELSEWHERE_OTHER_WALLET,
    MONEY_CASE.ELSEWHERE_OTHER_WALLET_UNREAD,
  ]) {
    const { frames } = await run(name);
    assert.doesNotMatch(frames.at(-1)!, /USDC in open channels 1\.00/, name);
  }
});
