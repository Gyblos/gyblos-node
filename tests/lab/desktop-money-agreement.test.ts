import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MONEY_CASE } from '../support/desktop-money-case';
import { moneyRuns } from '../support/desktop-money-run';

const run = moneyRuns();

void test('a deposit made by a request is never counted twice in Total', async () => {
  const { frames } = await run(MONEY_CASE.DEPOSIT);
  assert.doesNotMatch(frames.join('\n'), /2\.99/);
  assert.match(frames.at(-1)!, /^1\.00 USDC .*\| Total USDC 1\.99 /);
  assert.match(frames.at(-1)!, /Available USDC 1\.00 /);
});

void test('Total is unknown while the balance after a deposit cannot be read', async () => {
  const { frames } = await run(MONEY_CASE.DEPOSIT_UNREAD);
  assert.doesNotMatch(frames.join('\n'), /2\.99/);
  assert.match(frames.at(-1)!, /Total USDC Unknown /);
  assert.match(frames.at(-1)!, /Available USDC 1\.00, last checked /);
});

void test('the chat bar notices by itself that an opening channel opened', async () => {
  const { frames, listsAfter } = await run(MONEY_CASE.OPENS_LATER);
  assert.equal(listsAfter, 0);
  assert.ok(frames.some((frame) => frame.includes('1.00 opening')));
  assert.doesNotMatch(frames.join('\n'), /2\.99/);
  assert.match(frames.at(-1)!, /Total USDC 1\.99 /);
});

void test('screens that share a balance keep their own retry pace in an outage', async () => {
  const { delays } = await run(MONEY_CASE.OUTAGE);
  assert.deepEqual(
    delays.slice(0, 6),
    [5000, 5000, 15_000, 15_000, 60_000, 60_000],
  );
});

void test('one missed balance read after a deposit is retried until Total is known', async () => {
  const { frames } = await run(MONEY_CASE.MISSED_READ);
  assert.doesNotMatch(frames.join('\n'), /2\.99/);
  assert.match(frames.at(-1)!, /^1\.00 USDC .*\| Total USDC 1\.99 /);
});

void test('a balance read that joins an older one never counts a second deposit twice', async () => {
  const { frames } = await run(MONEY_CASE.MERGED_READS);
  assert.doesNotMatch(frames.join('\n'), /Total USDC 2\.98/);
  assert.match(frames.at(-1)!, /^0\.00 USDC .*\| Total USDC 1\.98 /);
});

void test('a channel list slower than the poll still shows that the channel opened', async () => {
  const { frames } = await run(MONEY_CASE.SLOW_LIST);
  assert.match(frames.at(-1)!, /^1\.00 USDC .*\| Total USDC 1\.99 /);
});

void test('another wallet never shows the channel money of the one before', async () => {
  const { frames } = await run(MONEY_CASE.OTHER_WALLET);
  assert.ok(frames.some((frame) => /Total USDC 1\.99 /.test(frame)));
  assert.doesNotMatch(
    frames.join('\n'),
    /Available USDC 3\.00 USDC in open channels 0\.99/,
  );
  assert.match(frames.at(-1)!, /^3\.00 USDC .*\| Total USDC 3\.00 /);
});

void test('a deposit made during the first balance read is never counted twice', async () => {
  const { frames } = await run(MONEY_CASE.SLOW_START);
  assert.doesNotMatch(frames.join('\n'), /2\.99/);
  assert.match(frames.at(-1)!, /^1\.00 USDC .*\| Total USDC 1\.99 /);
});

void test('an answer paid from an open channel reads the wallet once', async () => {
  const { frames, reads } = await run(MONEY_CASE.SPEND);
  assert.equal(reads, 1);
  assert.match(frames.at(-1)!, /Total USDC 1\.98 /);
});

void test('a channel opened by picking a seller reaches the balance without a question', async () => {
  const { frames } = await run(MONEY_CASE.PICK);
  assert.doesNotMatch(frames.join('\n'), /Total USDC 3\.00/);
  assert.match(frames.at(-1)!, /^1\.00 USDC .*\| Total USDC 2\.00 /);
  assert.match(frames.at(-1)!, /USDC in open channels 1\.00/);
});

void test('the chat stops watching for a picked channel after a while', async () => {
  const { watched, listsAfter } = await run(MONEY_CASE.PICK_IDLE);
  assert.ok(Number(watched) > 1, 'it watched before stopping');
  assert.equal(listsAfter, 0);
});

const totals = (frames: readonly string[]) =>
  frames.map((frame) => / Total USDC (\S+) /.exec(frame)?.[1] ?? '');

void test('Total stays the money on chain while a channel opens, before and after the deposit leaves the wallet', async () => {
  const { frames, chain } = await run(MONEY_CASE.OPENING);
  const shown = totals(frames);
  const opening = frames.filter((frame) => frame.includes('1.00 opening'));
  assert.ok(opening.length > 0);
  for (const frame of opening)
    assert.match(
      frame,
      /^1\.00 USDC .*Total USDC 2\.00 .*Available USDC 1\.00 /,
    );
  assert.ok(!shown.includes('Unknown'), frames.join('\n'));
  shown.forEach((total, index) => {
    if (total === 'Checking…') return;
    assert.equal(
      total,
      chain[index] === '2000000' ? '2.00' : '1.99',
      frames[index],
    );
  });
  assert.match(frames.at(-1)!, /^1\.00 USDC .*\| Total USDC 1\.99 /);
});

void test('money that arrives while a channel opens leaves the amounts checking instead of wrong', async () => {
  const { frames } = await run(MONEY_CASE.OPENING_TOP_UP);
  assert.ok(frames.some((frame) => /1\.00 opening/.test(frame)));
  assert.match(
    frames.at(-1)!,
    /^Checking balance… .*\| Total USDC Checking… .*Available USDC Checking balance… .*1\.00 opening/,
  );
});

void test('a channel that keeps opening for long keeps its Total', async () => {
  for (const name of [MONEY_CASE.OPENING_LONG, MONEY_CASE.OPENING_CLOCK_BACK]) {
    const { frames } = await run(name);
    assert.ok(
      frames.some((frame) => /Total USDC 2\.00 .*1\.00 opening/.test(frame)),
      name,
    );
    assert.match(frames.at(-1)!, /Total USDC 2\.00 .*1\.00 opening/, name);
  }
});

const openingTotals = (frames: readonly string[], chain: readonly string[]) =>
  frames
    .map((frame, index) => ({
      frame,
      total: totals([frame])[0],
      real: (Number(chain[index]) / 1_000_000).toFixed(2),
    }))
    .filter(({ frame }) => frame.includes('1.00 opening'));
const wrongTotal = ({
  total,
  real,
}: ReturnType<typeof openingTotals>[number]) =>
  total !== real && total !== 'Checking…';

void test('a balance read long before the opening is checked again before it counts', async () => {
  for (const name of [
    MONEY_CASE.OPENING_AFTER_IDLE,
    MONEY_CASE.OPENING_AFTER_SLEEP,
    MONEY_CASE.OPENING_OLD_READING,
  ]) {
    const { frames, chain } = await run(name);
    const opening = openingTotals(frames, chain);
    assert.ok(opening.length > 0, name);
    assert.deepEqual(opening.filter(wrongTotal), [], frames.join('\n'));
  }
});

void test('a question asked after a long pause reads the wallet again, so Total stays while its channel opens', async () => {
  const { frames } = await run(MONEY_CASE.OPENING_RENEWED);
  const opening = frames.filter((frame) => frame.includes('1.00 opening'));
  assert.ok(opening.length > 0);
  for (const frame of opening)
    assert.match(frame, /Total USDC 3\.00 .*Available USDC 2\.00 /);
});

void test('a channel opened and used up between two readings never leaves a wrong Total', async () => {
  const { frames, chain } = await run(MONEY_CASE.OPENING_AFTER_SPENT);
  const opening = openingTotals(frames, chain);
  assert.ok(opening.length > 0);
  assert.deepEqual(opening.filter(wrongTotal), [], frames.join('\n'));
});

void test('a refund the app has not noticed yet is never added to the channel that paid it', async () => {
  const { frames } = await run(MONEY_CASE.UNSEEN_REFUND);
  const wrong = totals(frames).filter(
    (total) => !['2.00', '2.80', 'Unknown', 'Checking…'].includes(total),
  );
  assert.deepEqual(wrong, [], frames.join('\n'));
  assert.match(frames.at(-1)!, /Total USDC 2\.80 /);
});

void test('a refund that lands while another channel opens is never counted twice', async () => {
  const { frames } = await run(MONEY_CASE.REFUND_WHILE_OPENING);
  assert.doesNotMatch(frames.join('\n'), /Total USDC 3\.60 /);
  assert.match(frames.at(-1)!, /Total USDC Checking… /);
});

void test('a slow channel list still ends the wait for a refund', async () => {
  const { frames } = await run(MONEY_CASE.REFUND_SLOW_LIST);
  assert.ok(totals(frames).includes('Checking…'), frames.join('\n'));
  assert.match(frames.at(-1)!, /Total USDC 2\.80 /);
});

void test('the wait for a refund stops listing channels when the buyer leaves the chat', async () => {
  const { watched, listsAfter } = await run(MONEY_CASE.REFUND_LEFT_CHAT);
  assert.ok(Number(watched) > 2, 'it listed while it waited');
  assert.equal(listsAfter, 0);
});

void test('a refund is not counted twice when the buyer comes back to the chat much later', async () => {
  const { frames } = await run(MONEY_CASE.REFUND_BACK_LATE);
  assert.doesNotMatch(frames.join('\n'), /Total USDC 3\.60 /);
  assert.match(frames.at(-1)!, /Total USDC 2\.80 /);
});

void test('a top-up equal to an open channel is counted after a while, even with new readings', async () => {
  const { frames, listsAfter } = await run(MONEY_CASE.EQUAL_TOP_UP);
  assert.ok(totals(frames).includes('Checking…'), frames.join('\n'));
  assert.match(frames.at(-1)!, /Total USDC 4\.00 /);
  assert.equal(listsAfter, 0);
});

void test('a Total remembered for one wallet is never shown for another', async () => {
  const { frames, chain } = await run(MONEY_CASE.OPENING_OTHER_WALLET);
  const after = totals(frames).filter((_, at) => chain[at] === '3000000');
  assert.ok(!after.includes('2.00'), frames.join('\n'));
  assert.match(frames.at(-1)!, /Total USDC Unknown .*1\.00 opening/);
});

void test('a seller that cannot be checked does not hide the wallet balance', async () => {
  const { frames } = await run(MONEY_CASE.SELLER_UNREAD);
  assert.ok(!totals(frames).includes('Unknown'), frames.join('\n'));
  assert.doesNotMatch(frames.join('\n'), /2\.99/);
  assert.match(
    frames.at(-1)!,
    /^1\.00 USDC .*\| Total USDC 1\.99 .*Available USDC 1\.00 /,
  );
});

void test('a buyer that does not answer still shows no wallet balance', async () => {
  const { frames } = await run(MONEY_CASE.BUYER_STOPPED);
  assert.match(
    frames.at(-1)!,
    /Balance unavailable .*Total USDC Unknown .*Available USDC Unknown /,
  );
});

void test('money that arrived while the window was hidden shows on return, without a wrong Total', async () => {
  const { frames, quiet, watched } = await run(MONEY_CASE.WATCH_RETURN);
  assert.ok(Number(quiet) > 1, 'a visible window read the balance');
  assert.equal(watched, 0, 'a hidden window read the balance');
  assert.equal(frames.filter((frame) => frame.includes('2.00')).length, 1);
  assert.deepEqual(
    totals(frames).filter((total) => total !== 'Checking…'),
    ['2.00', '5.00'],
  );
  assert.match(frames.at(-1)!, /^5\.00 USDC .*Available USDC 5\.00 /);
});

void test('a failed balance is not retried while the window is hidden', async () => {
  const { frames, watched } = await run(MONEY_CASE.WATCH_OUTAGE);
  assert.equal(watched, 0, 'a hidden window read the balance');
  assert.match(frames.join('\n'), /last checked/);
  assert.match(frames.at(-1)!, /^5\.00 USDC .*Available USDC 5\.00 /);
});

void test('a deposit that ends while the window is hidden is read on return and never counted twice', async () => {
  const { frames, listed, watched } = await run(MONEY_CASE.WATCH_DEPOSIT);
  assert.equal(watched, 0, 'a hidden window read the balance');
  assert.equal(listed, 0, 'a hidden window listed the channels');
  assert.doesNotMatch(frames.join('\n'), /2\.99/);
  assert.match(frames.at(-1)!, /Total USDC 1\.99 .*Available USDC 1\.00 /);
});

for (const [screen, name] of [
  ['Chat with a channel opening', MONEY_CASE.WATCH_LISTS],
  ['Billing', MONEY_CASE.WATCH_BILLING],
] as const)
  void test(`${screen} stops listing channels while the window is hidden`, async () => {
    const { listed, quiet } = await run(name);
    assert.equal(listed, 0, 'a hidden window listed the channels');
    assert.ok(Number(quiet) > 1, 'it listed again on return');
  });

void test('a wallet that changes while the window is hidden is read on return', async () => {
  const { frames, listed, watched } = await run(MONEY_CASE.WATCH_OTHER_WALLET);
  assert.equal(watched, 0, 'a hidden window read the balance');
  assert.equal(listed, 0, 'a hidden window listed the channels');
  assert.match(frames.at(-1)!, /^5\.00 USDC .*Available USDC 5\.00 /);
});

void test('Total settles when listing the channels takes longer than the next balance read', async () => {
  const { frames } = await run(MONEY_CASE.WATCH_SLOW_LIST);
  assert.match(frames.at(-1)!, /Total USDC 5\.00 .*Available USDC 5\.00 /);
});

void test('a refund is never counted twice when listing the channels is slower than reading the balance', async () => {
  const { frames } = await run(MONEY_CASE.WATCH_SLOW_REFUND);
  assert.doesNotMatch(frames.join('\n'), /Total USDC 2\.98 /);
  assert.ok(totals(frames).includes('Checking…'), frames.join('\n'));
  assert.match(frames.at(-1)!, /Total USDC 1\.99 .*Available USDC 1\.99 /);
});

void test('a refund that arrived before hiding the window is never counted twice after a long absence', async () => {
  const { frames } = await run(MONEY_CASE.WATCH_HIDDEN_REFUND);
  assert.ok(totals(frames).includes('Checking…'), frames.join('\n'));
  assert.doesNotMatch(frames.join('\n'), /Total USDC 2\.98 /);
  assert.match(frames.at(-1)!, /Total USDC 1\.99 .*Available USDC 1\.99 /);
});

void test('the channels are listed again when a balance read crossed a list in progress', async () => {
  const { frames, listsAfter } = await run(MONEY_CASE.WATCH_CROSSED_LIST);
  assert.match(frames.at(-1)!, /Total USDC 2\.99 .*in open channels 0\.99/);
  assert.equal(listsAfter, 0);
});
