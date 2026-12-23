import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  composerFigures,
  knownTotal,
  MONEY_AGREEMENT,
  moneyAgreement,
  type KnownTotal,
} from '@gyblos/desktop/composer-funding';

const CAP = { spentAtomic: '1000000', limitAtomic: '4000000' };

void test('Available is the wallet balance and open channels are never subtracted from it', () => {
  const figures = composerFigures({
    balanceAtomic: '2000000',
    heldAtomic: '1000000',
    cap: null,
    blocked: false,
  });
  assert.equal(figures.available, '2.00');
  assert.equal(figures.held, '1.00');
  assert.equal(figures.total, '3.00');
});

void test('an unknown wallet balance shows no figure, never zero', () => {
  const figures = composerFigures({
    balanceAtomic: null,
    heldAtomic: '1000000',
    cap: null,
    blocked: false,
  });
  assert.equal(figures.available, null);
  assert.equal(figures.total, null);
  assert.equal(figures.held, '1.00');
});

void test('unknown open channels leave Total unknown while Available stays known', () => {
  const figures = composerFigures({
    balanceAtomic: '2000000',
    heldAtomic: null,
    cap: null,
    blocked: false,
  });
  assert.equal(figures.available, '2.00');
  assert.equal(figures.held, null);
  assert.equal(figures.total, null);
});

void test('no cap shows no chat limit item instead of an unavailable notice', () => {
  const figures = composerFigures({
    balanceAtomic: '2000000',
    heldAtomic: '0',
    cap: null,
    blocked: false,
  });
  assert.equal(figures.limit, null);
});

void test('a zero limit shows Free models only in the composer', () => {
  const figures = composerFigures({
    balanceAtomic: '2000000',
    heldAtomic: '0',
    cap: { spentAtomic: '0', limitAtomic: '0' },
    blocked: false,
  });
  assert.deepEqual(figures.limit, { freeOnly: true });
});

void test('a cap shows the percentage of the limit that is used', () => {
  const figures = composerFigures({
    balanceAtomic: '2000000',
    heldAtomic: '0',
    cap: CAP,
    blocked: false,
  });
  assert.deepEqual(figures.limit, { percent: 25 });
});

void test('the percentage stops at 100 when spending passes the limit', () => {
  const figures = composerFigures({
    balanceAtomic: '0',
    heldAtomic: '0',
    cap: { spentAtomic: '9000000', limitAtomic: '4000000' },
    blocked: false,
  });
  assert.deepEqual(figures.limit, { percent: 100 });
});

void test('blocked spending asks the buyer to review the payment', () => {
  const figures = composerFigures({
    balanceAtomic: '2000000',
    heldAtomic: '0',
    cap: CAP,
    blocked: true,
  });
  assert.deepEqual(figures.limit, { review: true });
});

void test('a deposit that is opening is named as opening and leaves Total unknown instead of missing', () => {
  const opening = composerFigures({
    balanceAtomic: '0',
    heldAtomic: '0',
    openingAtomic: '2000000',
    cap: null,
    blocked: false,
  });
  assert.equal(opening.available, '0.00');
  assert.equal(opening.held, '2.00 opening');
  assert.equal(opening.total, null);
  const mixed = composerFigures({
    balanceAtomic: '0',
    heldAtomic: '750000',
    openingAtomic: '1000000',
    cap: null,
    blocked: false,
  });
  assert.equal(mixed.held, '0.75 + 1.00 opening');
  assert.equal(mixed.total, null);
});

void test('Total waits for a balance read that started after the channel money changed', () => {
  const read = {
    balanceAtomic: '2000000',
    since: 3,
    failedAfter: null,
    listedWith: '2000000',
    changedAfter: 0,
  };
  assert.equal(moneyAgreement(read), MONEY_AGREEMENT.AGREED);
  const changed = { ...read, changedAfter: 3 };
  assert.equal(moneyAgreement(changed), MONEY_AGREEMENT.SETTLING);
  assert.equal(
    moneyAgreement({ ...changed, failedAfter: 3 }),
    MONEY_AGREEMENT.UNREAD,
  );
  assert.equal(
    moneyAgreement({ ...changed, since: 4 }),
    MONEY_AGREEMENT.AGREED,
  );
  assert.equal(
    moneyAgreement({ ...read, listedWith: '3000000' }),
    MONEY_AGREEMENT.SETTLING,
  );
  assert.equal(
    moneyAgreement({ ...changed, balanceAtomic: null }),
    MONEY_AGREEMENT.AGREED,
  );
});

const CHAIN_STEPS = 6;
const DEPOSIT = 100;
const OUTSIDE = 25;
const SPENT = 1;
const START = { wallet: 1000, held: DEPOSIT };

type World = {
  wallet: number;
  held: number;
  unspent: number;
  landed: number;
  row: { held: number; opening: number; closing: boolean };
  key: number;
  order: number;
  balance: { atomic: number; since: number };
  list: World['row'] & {
    key: number;
    since: number;
    listedWith: number;
    spent: number;
  };
  changedAfter: number;
  known: KnownTotal | null;
  truths: { at: number; atomic: number }[];
  now: number;
  readAt: { balance: number; list: number };
};
const beforeSpending = (world: World) =>
  world.wallet + world.held + world.landed + DEPOSIT - world.unspent;
const EVENTS: Record<string, (world: World) => void> = {
  opening: (world) => {
    world.row = { ...world.row, opening: DEPOSIT };
    world.key++;
  },
  landed: (world) => {
    if (world.row.opening === 0) return;
    world.wallet -= DEPOSIT;
    world.landed = DEPOSIT;
  },
  confirmed: (world) => {
    if (world.landed === 0) return;
    world.row = {
      ...world.row,
      opening: 0,
      held: world.row.held + DEPOSIT,
    };
    world.key++;
  },
  closing: (world) => {
    world.row = { ...world.row, closing: true };
  },
  refunded: (world) => {
    if (!world.row.closing) return;
    world.wallet += world.held;
    world.held = 0;
  },
  closed: (world) => {
    if (!world.row.closing || world.held > 0) return;
    world.row = {
      ...world.row,
      closing: false,
      held: world.row.held - world.unspent,
    };
    world.key++;
  },
  spent: (world) => {
    if (world.row.closing || world.held === 0) return;
    world.held -= SPENT;
    world.unspent -= SPENT;
    world.row = { ...world.row, held: world.row.held - SPENT };
  },
  arrived: (world) => {
    world.wallet += OUTSIDE;
  },
  sent: (world) => {
    world.wallet -= OUTSIDE;
  },
};
const READS: Record<string, (world: World) => void> = {
  balance: (world) => {
    world.balance = { atomic: world.wallet, since: ++world.order };
    world.readAt = { ...world.readAt, balance: world.now };
  },
  list: (world) => {
    if (world.key !== world.list.key) world.changedAfter = world.order;
    world.list = {
      ...world.row,
      key: world.key,
      since: world.balance.since,
      listedWith: world.balance.atomic,
      spent: DEPOSIT - world.unspent,
    };
    world.readAt = { ...world.readAt, list: world.now };
  },
};

function look(world: World) {
  const balanceAtomic = String(world.balance.atomic);
  const heldAtomic = String(world.list.held);
  const openingAtomic = String(world.list.opening);
  const agreement = moneyAgreement({
    balanceAtomic,
    since: world.balance.since,
    failedAfter: null,
    listedWith: String(world.list.listedWith),
    changedAfter: world.changedAfter,
  });
  world.known = knownTotal(world.known, {
    balanceAtomic,
    heldAtomic,
    openingAtomic,
    agreed:
      agreement === MONEY_AGREEMENT.AGREED &&
      world.list.since === world.balance.since,
    returning: world.list.closing,
  });
  if (world.list.opening === 0) return null;
  return composerFigures({
    balanceAtomic,
    heldAtomic,
    openingAtomic,
    known: world.known,
    cap: null,
    blocked: false,
  }).total;
}

function begin(): World {
  return {
    ...START,
    unspent: DEPOSIT,
    landed: 0,
    row: { held: DEPOSIT, opening: 0, closing: false },
    key: 0,
    order: 1,
    balance: { atomic: START.wallet, since: 1 },
    list: {
      held: DEPOSIT,
      opening: 0,
      closing: false,
      key: 0,
      since: 1,
      listedWith: START.wallet,
      spent: 0,
    },
    changedAfter: 0,
    known: {
      balanceAtomic: String(START.wallet),
      heldAtomic: String(DEPOSIT),
      deposited: false,
    },
    truths: [{ at: 0, atomic: START.wallet + DEPOSIT }],
    now: 0,
    readAt: { balance: 0, list: 0 },
  };
}

function step(world: World, name: string, path: readonly string[]) {
  const next = { ...world, truths: [...world.truths], now: world.now + 1 };
  const read = READS[name];
  if (read) read(next);
  else EVENTS[name]!(next);
  next.truths.push({ at: next.now, atomic: beforeSpending(next) });
  if (!read) return { next, total: undefined };
  const total = look(next);
  const since = Math.min(next.readAt.balance, next.readAt.list);
  const real = next.truths
    .filter(({ at }) => at >= since)
    .map(({ atomic }) => figure(atomic - next.list.spent));
  assert.ok(
    total === null || real.includes(total),
    path.join(' > ') + ': shows ' + total + ', chain ' + real.join(' '),
  );
  return { next, total };
}

function explore(steps: number, visit: (total: string | null) => void) {
  const walk = (world: World, left: readonly string[], path: string[]) => {
    if (path.length === steps) return;
    for (const name of [...left, ...Object.keys(READS)]) {
      if (name === path.at(-1)) continue;
      const taken = [...path, name];
      const { next, total } = step(world, name, taken);
      if (total !== undefined) visit(total);
      walk(
        next,
        left.filter((item) => item !== name),
        taken,
      );
    }
  };
  walk(begin(), Object.keys(EVENTS), []);
}
const figure = (atomic: number) =>
  composerFigures({
    balanceAtomic: String(atomic),
    heldAtomic: '0',
    cap: null,
    blocked: false,
  }).total;

void test('while a channel opens Total is the money on chain or unknown, in every order of events and reads', () => {
  const seen = { known: 0, unknown: 0 };
  explore(CHAIN_STEPS, (total) => {
    if (total === null) seen.unknown++;
    else seen.known++;
  });
  assert.ok(seen.known > 0 && seen.unknown > 0);
});

void test('a refund and a new deposit of the same amount never leave Total short', () => {
  const path = 'closing refunded closed list opening landed balance list';
  let world = begin();
  let shown: string | null | undefined;
  const names = path.split(' ');
  for (const name of names) {
    const { next, total } = step(world, name, names);
    world = next;
    shown = total;
  }
  assert.equal(shown, null);
});

void test('a deposit larger than the wallet is never subtracted from it', () => {
  const known = { balanceAtomic: '5', heldAtomic: '0', deposited: false };
  assert.equal(
    knownTotal(known, {
      balanceAtomic: '5',
      heldAtomic: '0',
      openingAtomic: '6',
      agreed: true,
      returning: false,
    }),
    null,
  );
});
