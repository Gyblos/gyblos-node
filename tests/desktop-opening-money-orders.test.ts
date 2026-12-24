import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  listChannels,
  NO_OPENING,
  openingView,
  readWallet,
} from '@gyblos/desktop/opening-money';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

import { DEPOSIT, opening, row, type Row } from './support/opening-money-rows';

type Reading = Parameters<typeof readWallet>[1];
const OUTSIDE = 25n;
const SEEN = { at: 0, now: 0 };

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
  other: boolean;
  order: number;
  state: typeof NO_OPENING;
  rows: readonly Row[];
  read: { landed: boolean; refunded: boolean; other: boolean };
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
    other: false,
    order: reading.order,
    state: listed
      ? listChannels(readWallet(NO_OPENING, reading), rows, {
          ...SEEN,
          seen: reading.order,
        })
      : { ...readWallet(NO_OPENING, reading), unlisted: true },
    rows: listed ? rows : [],
    read: { landed: false, refunded: false, other: false },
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
  const other = world.other ? [row('other', DEPOSIT)] : [];
  const own = world.closed ? other : [old, ...other];
  if (!world.opening || world.failed) return own;
  return [...own, world.confirmed ? row('new', DEPOSIT) : opening()];
}

const refunded = (world: World) => world.closing && world.old === 0n;
const ask = (world: World) => ({
  atomic: world.wallet,
  order: world.order + 1,
  since: world.order + 1,
  landed: world.landed,
  refunded: refunded(world),
  other: world.other,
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
  other: ({ wallet }) => ({ other: true, wallet: wallet - DEPOSIT }),
  sent: ({ wallet }) => ({ wallet: wallet - OUTSIDE }),
};
const LOOKS: Record<string, Step> = {
  balance: (world) => {
    const reading = ask(world);
    return {
      order: reading.order,
      read: reading,
      state: readWallet(world.state, reading),
    };
  },
  asks: (world) => {
    if (world.asked) return null;
    const asked = ask(world);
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
  const { now, listedAt } = world.state;
  if (inWallet === null || listedAt >= now!.reading.since) return false;
  const named = (id: string) =>
    world.rows.some(({ sellerNodeId }) => sellerNodeId.endsWith(id));
  if (world.read.other && !named('other')) return false;
  const inReading =
    (named('new') && !world.read.landed ? DEPOSIT : 0n) +
    (named('other') && !world.read.other ? DEPOSIT : 0n);
  assert.equal(inWallet, inReading, path);
  if (!world.state.rows) return true;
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
  const { known, unknown } = explore(80n, 6, false);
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
