import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MONEY_CASE, type MoneyCase } from '../support/desktop-money-case';
import { moneyRuns } from '../support/desktop-money-run';

const run = moneyRuns();
const WAIT = 'Checking balance…';
const FIGURES = {
  bar: /^(.*?) Available in your wallet/,
  total: / Total USDC (.*?) Balance, last checked,/,
  available: /last checked, Available USDC (.*?) USDC in open channels/,
  held: /last checked, .*? USDC in open channels ([\d.]+(?: opening)?)/,
  billing: /New channels are paid from here\. (.*?) USDC in open channels/,
  billingHeld: /when the channel closes\. ([\d.]+)/,
  method: /USDC wallet (?:Devnet|Buyer wallet) (.*?) Add funds/,
  wallet: /Available balance (.*?) Add funds/,
  send: /Send decides with (\d+)/,
} as const;
type Figures = Record<keyof typeof FIGURES, string>;

function figures(frame: string) {
  const read = (name: keyof typeof FIGURES) =>
    FIGURES[name].exec(frame)?.[1] ?? '';
  return {
    bar: read('bar'),
    total: read('total'),
    available: read('available'),
    held: read('held'),
    billing: read('billing'),
    billingHeld: read('billingHeld'),
    method: read('method'),
    wallet: read('wallet'),
    send: read('send'),
  } satisfies Figures;
}

async function screens(name: MoneyCase) {
  const { frames } = await run(name);
  const shown = frames.map(figures);
  const story = shown.map((row) => Object.values(row).join(' | ')).join('\n');
  return { shown, story, last: shown.at(-1)! };
}

const amount = (text: string) => Number(/^[\d.]+/.exec(text)?.[0] ?? 0);
const opening = ({ held }: Figures) => held.endsWith('opening');
const sameList = ({ held, billingHeld }: Figures) =>
  billingHeld === '' || amount(held) === amount(billingHeld);

function neverMoreThan(money: number, shown: readonly Figures[]) {
  for (const row of shown.filter(sameList)) {
    const held = amount(row.held);
    for (const place of [
      row.bar,
      row.available,
      row.billing,
      row.method,
      row.wallet,
    ])
      assert.ok(amount(place) + held <= money, JSON.stringify(row));
    assert.ok(amount(row.total) <= money, JSON.stringify(row));
  }
}

const settled = {
  bar: '1.00 USDC',
  total: '2.00',
  available: '1.00',
  billing: '1.00 Ready to use',
  method: '1 USDC',
  wallet: '1 USDC',
};
const returned = {
  bar: '2.00 USDC',
  total: '2.00',
  available: '2.00',
  billing: '2.00 Ready to use',
  method: '2 USDC',
  wallet: '2 USDC',
};
const pick = (row: Figures) => ({
  bar: row.bar,
  total: row.total,
  available: row.available,
  billing: row.billing,
  method: row.method,
  wallet: row.wallet,
});

for (const [what, name] of [
  ['a first purchase', MONEY_CASE.FIRST_PURCHASE],
  ['a deposit that moves to another seller', MONEY_CASE.DEPOSIT_MOVED],
] as const)
  void test(`${what} counts the opening deposit once on every screen`, async () => {
    const { shown, story, last } = await screens(name);
    const during = shown.filter((row) => opening(row) && sameList(row));
    assert.ok(during.length > 0, story);
    for (const row of during) assert.deepEqual(pick(row), settled, story);
    neverMoreThan(2, shown);
    assert.deepEqual(pick(last), settled, story);
    assert.equal(last.held, '1.00');
  });

void test('what decides a payment keeps the wallet balance while the shown amount leaves the deposit out', async () => {
  const { shown, story } = await screens(MONEY_CASE.FIRST_PURCHASE);
  const during = shown.filter((row) => opening(row) && sameList(row));
  assert.equal(during[0]?.send, '2000000', story);
  assert.equal(during[0]?.wallet, '1 USDC', story);
});

void test('a deposit that fails to open is available again on every screen', async () => {
  const { shown, story, last } = await screens(MONEY_CASE.OPENING_FAILS);
  assert.ok(shown.some(opening), story);
  neverMoreThan(2, shown);
  assert.deepEqual(pick(last), returned, story);
});

void test('the status bar follows an opening after the buyer leaves the chat', async () => {
  const opened = await screens(MONEY_CASE.LEFT_CHAT_OPENS);
  assert.ok(opened.shown.some(opening), opened.story);
  assert.equal(opened.last.bar, '1.00 USDC', opened.story);
  neverMoreThan(2, opened.shown);
  const failed = await screens(MONEY_CASE.LEFT_CHAT_FAILS);
  assert.ok(
    failed.shown.some((row) => row.bar === '1.00 USDC'),
    failed.story,
  );
  neverMoreThan(2, failed.shown);
  assert.equal(failed.last.bar, '2.00 USDC', failed.story);
  assert.equal(failed.last.total, '2.00', failed.story);
});

for (const [what, name, ends] of [
  ['before the deposit left', MONEY_CASE.REOPENED_BEFORE, settled],
  ['after the deposit left', MONEY_CASE.REOPENED_AFTER, settled],
  ['and its first list fails', MONEY_CASE.REOPENED_UNLISTED, settled],
  ['and the opening fails', MONEY_CASE.REOPENED_FAILS, returned],
] as const)
  void test(`an app reopened during an opening, ${what}, says it is checking until the opening ends`, async () => {
    const { shown, story, last } = await screens(name);
    const during = shown.filter((row) => opening(row) && sameList(row));
    assert.ok(during.length > 0, story);
    for (const row of during)
      assert.deepEqual(
        pick(row),
        {
          bar: WAIT,
          total: 'Checking…',
          available: WAIT,
          billing: '— ' + WAIT,
          method: WAIT,
          wallet: WAIT,
        },
        story,
      );
    assert.deepEqual(pick(last), ends, story);
  });

void test('an opening nobody can resolve, or a balance that cannot be read, never leaves the app checking', async () => {
  for (const name of [MONEY_CASE.REOPENED_STUCK, MONEY_CASE.REOPENED_OUTAGE]) {
    const { shown, story, last } = await screens(name);
    assert.ok(
      shown.some((row) => row.bar === WAIT),
      story,
    );
    assert.doesNotMatch(Object.values(pick(last)).join(' '), /Checking/, story);
    assert.match(last.bar, /, last checked$/, story);
  }
});
