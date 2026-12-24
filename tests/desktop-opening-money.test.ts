import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEVNET, MAINNET } from '@gyblos/config/network';
import type { BuyerFunding } from '@gyblos/desktop/funding-model';
import { countedOnce, createOpeningMoney } from '@gyblos/desktop/opening-money';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

import { DEPOSIT, opening, row, type Row } from './support/opening-money-rows';

const PAYER = 'payer';
const MINUTE_MS = 60_000;

function wallet() {
  const money = createOpeningMoney();
  let order = 0;
  money.follow(PAYER);
  return {
    money,
    read: (
      atomic: bigint,
      since = order + 1,
      network: BuyerFunding['network'] = MAINNET,
    ) => {
      const funding = { payer: PAYER, network, balanceAtomic: String(atomic) };
      money.read(funding, ++order, since);
    },
    list: (rows: readonly Row[] | null, at = 0) =>
      money.listing()(rows, at || order, at),
  };
}

void test('the same seller can be opened again before the last opening is read', () => {
  const { money, read, list } = wallet();
  list([]);
  read(1000n);
  list([]);
  list([opening()]);
  list([row('new', DEPOSIT)]);
  read(900n);
  list([row('new', DEPOSIT, { state: BUYER_CHANNEL_STATES.RETURNING })]);
  read(1000n);
  list([opening()]);
  assert.equal(money.snapshot().inWallet, DEPOSIT);
  read(900n);
  assert.equal(money.snapshot().inWallet, 0n);
});

void test('a channel listed as open and then as opening again is still the same deposit', () => {
  const { money, read, list } = wallet();
  const again = row('new', DEPOSIT, { depositPending: true });
  list([]);
  read(1000n);
  list([]);
  list([opening()]);
  read(900n);
  list([row('new', DEPOSIT)]);
  list([again]);
  assert.equal(money.snapshot().inWallet, 0n);
  assert.equal(money.snapshot().refunding, false);
  read(900n);
  list([again]);
  list([row('new', DEPOSIT)]);
  assert.equal(money.snapshot().inWallet, 0n);
  assert.equal(money.snapshot().refunding, false);
});

void test('a first list that fails is not a wallet without channels', () => {
  const { money, read, list } = wallet();
  list(null);
  read(1000n);
  assert.equal(money.snapshot().inWallet, 0n);
  assert.equal(money.snapshot().listed, false);
  list([opening()]);
  assert.equal(money.snapshot().inWallet, null);
  read(1000n);
  assert.equal(money.snapshot().inWallet, null);
  list([row('new', DEPOSIT)]);
  read(1000n);
  assert.equal(money.snapshot().inWallet, 0n);
});

void test('a first list that names an open channel asks for a newer balance', () => {
  const { money, read, list } = wallet();
  read(1000n);
  list([row('new', DEPOSIT)]);
  assert.equal(money.snapshot().owed, true);
  assert.equal(money.snapshot().landing, false);
  read(900n);
  assert.equal(money.snapshot().owed, false);
});

void test('two channels around the first list are never taken for one another', () => {
  const { money, read, list } = wallet();
  list(null);
  read(1000n);
  list([row('first', DEPOSIT), opening()]);
  read(900n);
  assert.equal(money.snapshot().inWallet, null);
  list([row('first', DEPOSIT), opening()]);
  read(800n);
  assert.equal(money.snapshot().inWallet, 0n);
});

void test('a deposit that left before the first balance is not taken out again', () => {
  const { money, read, list } = wallet();
  list([]);
  read(900n);
  list([opening()]);
  assert.equal(money.snapshot().inWallet, null);
});

void test('a new change asks for the balance again after an earlier one gave up', () => {
  const { money, read, list } = wallet();
  read(1000n);
  list([opening()]);
  for (let checks = 0; checks < 30; checks++) money.checked();
  assert.equal(money.snapshot().gaveUp, true);
  list([row('new', DEPOSIT)]);
  assert.equal(money.snapshot().owed, true);
  assert.equal(money.snapshot().gaveUp, false);
});

void test('many channels that return at once never hide the balance', () => {
  const { money, read, list } = wallet();
  const returning = { state: BUYER_CHANNEL_STATES.RETURNING };
  read(1000n);
  list(
    Array.from({ length: 16 }, (_, id) => row(String(id), DEPOSIT, returning)),
  );
  assert.equal(money.snapshot().inWallet, 0n);
});

void test('a change that cannot be read stops asking for the balance after a while', () => {
  const { money, read, list } = wallet();
  read(1000n);
  list([row('new', DEPOSIT)]);
  list([]);
  assert.equal(money.snapshot().owed, true);
  for (let checks = 0; checks < 30; checks++) money.checked();
  assert.equal(money.snapshot().gaveUp, true);
  read(1100n);
  assert.equal(money.snapshot().gaveUp, false);
});

void test('a balance smaller than the deposit cannot include it, even in a reopened app', () => {
  const { money, read, list } = wallet();
  read(DEPOSIT - 1n);
  list([opening()]);
  assert.equal(money.snapshot().inWallet, 0n);
});

void test('a first list that is slow does not hide the balance for long, and still counts when it comes', () => {
  const { money, read, list } = wallet();
  read(1000n);
  assert.equal(money.snapshot().inWallet, null);
  money.unlisted();
  assert.equal(money.snapshot().inWallet, 0n);
  assert.equal(money.snapshot().listed, false);
  list([opening()]);
  assert.equal(money.snapshot().inWallet, null);
});

void test('a reopened app does not guess, and a first deposit that leaves settles it', () => {
  const { money, read, list } = wallet();
  read(1000n);
  assert.equal(money.snapshot().inWallet, null, 'nothing was listed yet');
  list([opening()]);
  assert.equal(money.snapshot().inWallet, null);
  read(1000n);
  list([opening()]);
  assert.equal(money.snapshot().inWallet, null);
  read(900n);
  assert.equal(money.snapshot().inWallet, 0n);
});

void test('a reading older than a minute is read again before it is used for an opening', () => {
  const { money, read, list } = wallet();
  list([]);
  read(1000n, 1);
  list([], 2);
  list([opening()], MINUTE_MS + 2);
  assert.equal(money.stale(MINUTE_MS + 2), true);
  assert.equal(money.snapshot().inWallet, null);
  assert.equal(money.snapshot().owed, true);
  read(1000n, MINUTE_MS + 3);
  assert.equal(money.snapshot().inWallet, DEPOSIT);
  assert.equal(money.snapshot().owed, false);
});

void test('another network starts again, and a failed list never blocks the balance', () => {
  const { money, read, list } = wallet();
  list([]);
  read(1000n);
  list([]);
  list([opening()]);
  assert.equal(money.snapshot().inWallet, DEPOSIT);
  read(500n, 2, DEVNET);
  assert.equal(money.snapshot().listed, false);
  list(null);
  assert.equal(money.snapshot().inWallet, 0n);
});

void test('a wait that nobody can end stops saying it is checking', () => {
  const { money, read, list } = wallet();
  read(1000n);
  list([opening()]);
  assert.equal(money.snapshot().gaveUp, false);
  for (let checks = 0; checks < 30; checks++) money.checked();
  assert.equal(money.snapshot().gaveUp, true);
  const funding = { balanceAtomic: '1000' };
  assert.deepEqual(countedOnce(funding, money.snapshot()), {
    funding: { balanceAtomic: null, lastBalanceAtomic: '1000' },
    unsure: false,
  });
});

void test('the deposit is taken out of a balance that is known, late or smaller than it', () => {
  const money = { inWallet: DEPOSIT, gaveUp: false };
  const shown = (funding: Parameters<typeof countedOnce>[0]) =>
    countedOnce(funding, money).funding;
  assert.deepEqual(shown({ balanceAtomic: '1000' }), { balanceAtomic: '900' });
  assert.deepEqual(shown({ balanceAtomic: '40' }), { balanceAtomic: '0' });
  assert.deepEqual(shown({ balanceAtomic: null, lastBalanceAtomic: '1000' }), {
    balanceAtomic: null,
    lastBalanceAtomic: '900',
  });
  assert.deepEqual(shown({ balanceAtomic: null }), { balanceAtomic: null });
  assert.equal(shown(null), null);
});

void test('many openings at once stop counting instead of slowing the screen', () => {
  const { money, read, list } = wallet();
  read(1000n);
  list([]);
  const many = Array.from({ length: 40 }, (_, id) => opening(1n, String(id)));
  const started = performance.now();
  list(many);
  assert.equal(money.snapshot().inWallet, null);
  assert.ok(performance.now() - started < 1000);
  list([]);
  read(1000n);
  assert.equal(money.snapshot().inWallet, 0n);
});
