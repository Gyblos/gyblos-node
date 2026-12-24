import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEVNET, MAINNET } from '@gyblos/config/network';
import type { BuyerFunding } from '@gyblos/desktop/funding-model';
import {
  countedOnce,
  createOpeningMoney,
  listChannels,
  NO_OPENING,
  openingView,
  readWallet,
} from '@gyblos/desktop/opening-money';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

type Row = Parameters<typeof listChannels>[1][number];
type Reading = Parameters<typeof readWallet>[1];
const DEPOSIT = 100n;
const OUTSIDE = 25n;
const PAYER = 'payer';
const MINUTE_MS = 60_000;
const SEEN = { at: 0, now: 0 };

const row = (id: string, deposit: bigint, change: Partial<Row> = {}): Row => ({
  sellerNodeId: 'seller ' + id,
  channelId: id,
  depositAtomic: String(deposit),
  usedAtomic: '0',
  returnsAtomic: null,
  depositPending: false,
  refundSettled: false,
  state: BUYER_CHANNEL_STATES.OPEN,
  ...change,
});
const opening = (deposit = DEPOSIT, id = 'new') =>
  row(id, deposit, {
    channelId: '',
    depositPending: true,
    state: BUYER_CHANNEL_STATES.OPENING,
  });

type World = {
  wallet: bigint;
  old: bigint;
  used: bigint;
  closing: boolean;
  settled: boolean;
  closed: boolean;
  opening: boolean;
  landed: boolean;
  confirmed: boolean;
  failed: boolean;
  order: number;
  state: typeof NO_OPENING;
  rows: readonly Row[];
  read: { landed: boolean; refunded: boolean };
  asked: (Reading & World['read']) | null;
};

function begin(old: bigint, listed = true): World {
  const rows = [row('old', old)];
  const reading = { atomic: 1000n, order: 1, since: 1 };
  return {
    wallet: reading.atomic,
    old,
    used: 0n,
    closing: false,
    settled: false,
    closed: false,
    opening: false,
    landed: false,
    confirmed: false,
    failed: false,
    order: reading.order,
    state: listed
      ? listChannels(readWallet(NO_OPENING, reading), rows, {
          ...SEEN,
          seen: reading.order,
        })
      : { ...readWallet(NO_OPENING, reading), unlisted: true },
    rows: listed ? rows : [],
    read: { landed: false, refunded: false },
    asked: null,
  };
}

function rowsOnDisk(world: World, deposit: bigint): readonly Row[] {
  const old = row('old', deposit, {
    usedAtomic: String(world.used),
    refundSettled: world.settled,
    state: world.closing
      ? BUYER_CHANNEL_STATES.RETURNING
      : BUYER_CHANNEL_STATES.OPEN,
  });
  const own = world.closed ? [] : [old];
  if (!world.opening || world.failed) return own;
  return [...own, world.confirmed ? row('new', DEPOSIT) : opening()];
}

const refunded = (world: World) => world.closing && world.old === 0n;
const now = (world: World) => ({
  atomic: world.wallet,
  order: world.order + 1,
  since: world.order + 1,
  landed: world.landed,
  refunded: refunded(world),
});

type Step = (world: World, deposit: bigint) => Partial<World> | null;
const EVENTS: Record<string, Step> = {
  opening: () => ({ opening: true }),
  failed: ({ opening, landed }) =>
    opening && !landed ? { failed: true } : null,
  landed: ({ opening, failed, wallet }) =>
    opening && !failed ? { landed: true, wallet: wallet - DEPOSIT } : null,
  confirmed: ({ landed }) => (landed ? { confirmed: true } : null),
  spent: ({ closing, old, used }) =>
    closing ? null : { old: old - 1n, used: used + 1n },
  closing: () => ({ closing: true }),
  refunded: ({ closing, wallet, old }) =>
    closing ? { wallet: wallet + old, old: 0n } : null,
  settled: (world) => (refunded(world) ? { settled: true } : null),
  closed: (world) => (refunded(world) ? { closed: true } : null),
  arrived: ({ wallet }) => ({ wallet: wallet + OUTSIDE }),
  sent: ({ wallet }) => ({ wallet: wallet - OUTSIDE }),
};
const LOOKS: Record<string, Step> = {
  balance: (world) => {
    const reading = now(world);
    return {
      order: reading.order,
      read: reading,
      state: readWallet(world.state, reading),
    };
  },
  asks: (world) => {
    if (world.asked) return null;
    const asked = now(world);
    return { order: asked.order, asked };
  },
  answers: ({ asked, state }) => {
    if (!asked) return null;
    const next = readWallet(state, asked);
    return {
      asked: null,
      state: next,
      ...(next.now?.reading === asked && { read: asked }),
    };
  },
  list: (world, deposit) => {
    const rows = rowsOnDisk(world, deposit);
    const seen = world.state.now?.reading.order;
    return {
      rows,
      state: listChannels(world.state, rows, {
        ...SEEN,
        at: world.order,
        seen,
      }),
    };
  },
};

function look(world: World, path: string) {
  const { inWallet, refunding } = openingView(world.state);
  if (inWallet === null) return false;
  const opened = world.rows.some(({ sellerNodeId }) =>
    sellerNodeId.endsWith('new'),
  );
  const inReading = opened && !world.read.landed ? DEPOSIT : 0n;
  assert.equal(inWallet, inReading, path);
  const old = world.rows.find(({ channelId }) => channelId === 'old');
  const held = !!old && !old.refundSettled;
  const told = !held || old.state === BUYER_CHANNEL_STATES.RETURNING;
  if (!refunding && told) assert.equal(world.read.refunded, !held, path);
  return !refunding;
}

function explore(deposit: bigint, steps: number, listed = true) {
  const seen = { known: 0, unknown: 0 };
  const walk = (world: World, left: readonly string[], path: string[]) => {
    if (path.length === steps) return;
    for (const name of [...left, ...Object.keys(LOOKS)]) {
      const change =
        name === path.at(-1)
          ? null
          : (EVENTS[name] ?? LOOKS[name]!)(world, deposit);
      if (!change) continue;
      const next = { ...world, ...change };
      const taken = [...path, name];
      if (LOOKS[name])
        seen[look(next, taken.join(' > ')) ? 'known' : 'unknown']++;
      walk(
        next,
        left.filter((item) => item !== name),
        taken,
      );
    }
  };
  walk(begin(deposit, listed), Object.keys(EVENTS), []);
  return seen;
}

void test('an amount on screen always matches the wallet reading, in every order of events and reads', () => {
  const { known, unknown } = explore(80n, 6);
  assert.ok(known > 5 * unknown && unknown > 0, known + ' ' + unknown);
});

void test('an app whose first list failed never takes a deposit out twice, in every order', () => {
  const { known, unknown } = explore(80n, 5, false);
  assert.ok(known > 0 && unknown > 0, known + ' ' + unknown);
});

void test('a refund that cannot be told from the deposit says it is checking', () => {
  const path = 'closing list opening list refunded landed balance'.split(' ');
  let world = begin(DEPOSIT);
  for (const name of path) {
    const change = (EVENTS[name] ?? LOOKS[name]!)(world, DEPOSIT);
    world = { ...world, ...change };
  }
  assert.equal(openingView(world.state).inWallet, null);
});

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
