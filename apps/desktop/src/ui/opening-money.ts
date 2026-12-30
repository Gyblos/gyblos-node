import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

import type { DesktopChannel } from '../channels-model';
import type { BuyerFunding } from '../funding/model';
import { CHANNEL_ROWS, channelReturning } from './channel-rows';

type Row = Pick<
  DesktopChannel,
  | 'sellerNodeId'
  | 'channelId'
  | 'depositAtomic'
  | 'usedAtomic'
  | 'returnsAtomic'
  | 'depositPending'
  | 'refundSettled'
  | 'state'
>;
type Rows = {
  opening: ReadonlyMap<string, bigint>;
  held: ReadonlyMap<string, Row>;
};
type Story = ReadonlySet<string>;
type Reading = { atomic: bigint; order: number; since: number };
type Known = { reading: Reading; stories: readonly Story[] };
type State = {
  rows: Rows | null;
  unlisted: boolean;
  due: ReadonlyMap<string, bigint>;
  done: ReadonlyMap<string, number>;
  base: Known | null;
  now: Known | null;
  changedAt: number;
  listedAt: number;
  doubted: number | null;
  beside?: string;
};

const DEPOSIT = 'deposit ';
const REFUND = 'refund ';
const NOTHING: Story = new Set();
export const NO_OPENING: State = {
  rows: null,
  unlisted: false,
  due: new Map(),
  done: new Map(),
  base: null,
  now: null,
  changedAt: 0,
  listedAt: 0,
  doubted: null,
};

const isOld = ({ since }: Reading, now: number) =>
  Math.abs(now - since) > CHANNEL_ROWS.openingTotalMs;

function refundOf(row: Row) {
  const left = BigInt(row.depositAtomic) - BigInt(row.usedAtomic);
  return -BigInt(row.returnsAtomic ?? String(left));
}

function amountOf(due: State['due'], story: Story, kind = '') {
  let total = 0n;
  for (const key of story)
    if (key.startsWith(kind)) total += due.get(key) ?? 0n;
  return total;
}

function parts(story: Story): Story[] {
  if (story.size > CHANNEL_ROWS.openingStories) return [];
  let found = [NOTHING];
  for (const key of story)
    found = found.flatMap((part) => [part, new Set([...part, key])]);
  return found;
}

function distinct(stories: readonly Story[]) {
  return [
    ...new Map(
      stories.map((story) => [[...story].sort().join(), story]),
    ).values(),
  ];
}

function explain({ base, due, done, beside }: State, reading: Reading): Known {
  if (beside === String(reading.atomic))
    return {
      reading,
      stories: [new Set([...due.keys()].filter((key) => !done.has(key)))],
    };
  const waits = (story: Story) =>
    [...story].every((key) => (done.get(key) ?? Infinity) >= reading.since);
  const told = (base?.stories ?? []).flatMap((story) => {
    const before = amountOf(due, story) - (base?.reading.atomic ?? 0n);
    return parts(story).filter(
      (part) => waits(part) && amountOf(due, part) - reading.atomic === before,
    );
  });
  return {
    reading,
    stories: told.length
      ? distinct(told)
      : parts(new Set(due.keys())).filter(
          (part) =>
            waits(part) && amountOf(due, part, DEPOSIT) <= reading.atomic,
        ),
  };
}

function rowsOf(
  list: readonly Row[],
  before: Rows | null,
  read: boolean,
): Rows {
  const own = list.filter(
    (row) => row.state !== BUYER_CHANNEL_STATES.CLOSED && !row.refundSettled,
  );
  const isOpening = (row: Row) =>
    row.depositPending && (read || !before?.held.has(row.channelId));
  const opening = own.filter(isOpening);
  const held = own.filter((row) => !isOpening(row));
  return {
    opening: new Map(
      opening.map((row) => [row.sellerNodeId, BigInt(row.depositAtomic)]),
    ),
    held: new Map(held.map((row) => [row.channelId, row])),
  };
}

function compare(before: Rows | null, rows: Rows, list: readonly Row[]) {
  const waiting = new Map<string, bigint>();
  const ended = new Map<string, bigint>();
  const landed = [...rows.held.values()].filter(
    (row) => before && !before.held.has(row.channelId),
  );
  for (const [seller, amount] of rows.opening)
    waiting.set(DEPOSIT + seller, amount);
  for (const { sellerNodeId, channelId, depositAtomic } of landed) {
    const seen =
      before?.opening.has(sellerNodeId) && !rows.opening.has(sellerNodeId);
    const key = DEPOSIT + (seen ? sellerNodeId : channelId);
    ended.set(key, BigInt(depositAtomic));
  }
  for (const [id, row] of rows.held)
    if (channelReturning(row)) waiting.set(REFUND + id, refundOf(row));
  for (const [id, old] of before?.held ?? [])
    if (!rows.held.has(id)) {
      const last = list.find((row) => row.channelId === id) ?? old;
      if (!last.depositPending) ended.set(REFUND + id, refundOf(last));
    }
  return { waiting, ended };
}

export function listChannels(
  state: State,
  list: readonly Row[],
  read: { seen?: number; at: number; now: number; beside?: string },
): State {
  const { seen, at, now, beside } = read;
  const rows = rowsOf(list, state.rows, beside !== undefined);
  const { waiting, ended } = compare(state.rows, rows, list);
  const done = new Map(state.done);
  for (const key of ended.keys()) done.set(key, at);
  for (const key of waiting.keys()) done.delete(key);
  const due = new Map([...state.due].filter(([key]) => done.has(key)));
  for (const [key, amount] of [...waiting, ...ended]) due.set(key, amount);
  const fresh = [...due.keys()].filter(
    (key) => !state.due.has(key) || (state.done.has(key) && !done.has(key)),
  );
  const gone = [...state.due.keys()].some((key) => !due.has(key));
  const named =
    state.unlisted ||
    list.some((row) => row.state !== BUYER_CHANNEL_STATES.CLOSED);
  const { base } = state;
  const next: State = {
    ...state,
    rows,
    due,
    done,
    beside,
    base: base && {
      reading: base.reading,
      stories: distinct(
        base.stories.map(
          (story) =>
            new Set([...story, ...fresh].filter((key) => due.has(key))),
        ),
      ),
    },
    changedAt: ended.size > 0 || gone ? at : state.changedAt,
    listedAt: named && !state.rows ? at : state.listedAt,
  };
  const reading = state.now?.reading;
  if (!reading) return next;
  const known = explain(next, reading);
  return settle({
    ...next,
    now: known,
    base:
      reading.order === seen && reading.since > next.listedAt
        ? known
        : next.base,
    doubted:
      isOld(reading, now) && fresh.some((key) => key.startsWith(DEPOSIT))
        ? reading.order
        : state.doubted,
  });
}

function settle(state: State): State {
  const { base } = state;
  if (!base) return state;
  const over = ([key]: [string, unknown]) =>
    (state.done.get(key) ?? Infinity) < base.reading.since;
  return {
    ...state,
    due: new Map([...state.due].filter((entry) => !over(entry))),
    done: new Map([...state.done].filter((entry) => !over(entry))),
  };
}

export function readWallet(state: State, reading: Reading): State {
  if (state.now && reading.order <= state.now.reading.order) return state;
  return { ...state, now: explain(state, reading) };
}

export function openingView({
  rows,
  unlisted,
  due,
  done,
  now,
  changedAt,
  listedAt,
  doubted,
}: State) {
  const opening = [...due.keys()].some(
    (key) => key.startsWith(DEPOSIT) && !done.has(key),
  );
  const doubt = opening && doubted === now?.reading.order;
  const deposited = [...due.keys()].some((key) => key.startsWith(DEPOSIT));
  const amounts = new Set(
    now && deposited
      ? now.stories.map((story) => amountOf(due, story, DEPOSIT))
      : [0n],
  );
  const [only = null] = amounts;
  const told =
    !now || ((rows !== null || unlisted) && amounts.size === 1 && !doubt);
  const refunds = [...due.keys()].filter((key) => key.startsWith(REFUND));
  const refunding = !!now?.stories.some((story) =>
    refunds.some((key) => done.has(key) === story.has(key)),
  );
  const since = now?.reading.since ?? Infinity;
  return {
    inWallet: told ? only : null,
    listed: rows !== null,
    opening,
    owed: doubt || since <= Math.max(changedAt, listedAt),
    refunding,
    landing: told && !refunding && since <= changedAt && since > listedAt,
  };
}

const FACTS = [
  'inWallet',
  'listed',
  'opening',
  'owed',
  'refunding',
  'landing',
  'elsewhere',
  'gaveUp',
] as const;
export type OpeningMoney = ReturnType<typeof openingView> & {
  elsewhere: boolean;
  gaveUp: boolean;
};

const changeOf = ({ changedAt, listedAt, due, done }: State) =>
  [changedAt, listedAt, ...due.keys(), ...done.keys()].join();

type Listed = (
  rows: readonly Row[] | null,
  at: number,
  now?: number,
  beside?: string,
) => void;

export function createOpeningMoney() {
  const listeners = new Set<() => void>();
  let state = NO_OPENING;
  let owner = '';
  let network = '';
  let wallets = 0;
  let screens = 0;
  let checks = 0;
  const view = (): OpeningMoney => {
    const seen = openingView(state);
    if (seen.inWallet !== null && !seen.owed) checks = 0;
    return {
      ...seen,
      elsewhere: screens > 0,
      gaveUp: checks >= CHANNEL_ROWS.openingChecks,
    };
  };
  let snapshot = view();
  function change(next: State) {
    if (changeOf(next) !== changeOf(state)) checks = 0;
    state = next;
    const seen = view();
    if (FACTS.every((fact) => seen[fact] === snapshot[fact])) return;
    snapshot = seen;
    for (const listener of [...listeners]) listener();
  }
  function start(payer: string, on = '') {
    owner = payer;
    network = on;
    wallets++;
    change(NO_OPENING);
  }
  return {
    follow(payer: string) {
      if (owner !== payer) start(payer);
    },
    followsAnother: (payer: string) => owner !== '' && owner !== payer,
    listing(): Listed {
      const wallet = wallets;
      const seen = state.now?.reading.order;
      return (rows, at, now = Date.now(), beside) => {
        if (wallet !== wallets) return;
        if (rows) change(listChannels(state, rows, { seen, at, now, beside }));
        else change({ ...state, unlisted: true });
      };
    },
    read(
      funding: Pick<BuyerFunding, 'payer' | 'network' | 'balanceAtomic'>,
      order: number,
      since: number,
    ) {
      if (funding.balanceAtomic === null || funding.payer !== owner) return;
      if (network && network !== funding.network) start(owner, funding.network);
      network = funding.network;
      const atomic = BigInt(funding.balanceAtomic);
      change(readWallet(state, { atomic, order, since }));
    },
    unlisted() {
      change({ ...state, unlisted: true });
    },
    checked() {
      checks++;
      change(state);
    },
    shownElsewhere() {
      screens++;
      change(state);
      return () => {
        screens--;
        change(state);
      };
    },
    stale: (now = Date.now()) => !!state.now && isOld(state.now.reading, now),
    snapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export function countedOnce<
  T extends Pick<BuyerFunding, 'balanceAtomic' | 'lastBalanceAtomic'>,
>(
  funding: T | null,
  { inWallet, gaveUp }: Pick<OpeningMoney, 'inWallet' | 'gaveUp'>,
): { funding: T | null; unsure: boolean } {
  const known = funding?.balanceAtomic ?? null;
  const atomic = known ?? funding?.lastBalanceAtomic;
  if (!funding || atomic === undefined || inWallet === 0n)
    return { funding, unsure: false };
  if (inWallet === null) {
    if (known === null) return { funding, unsure: false };
    if (!gaveUp) return { funding: null, unsure: true };
    return {
      funding: { ...funding, balanceAtomic: null, lastBalanceAtomic: known },
      unsure: false,
    };
  }
  const left = BigInt(atomic) - inWallet;
  const shown = String(left > 0n ? left : 0n);
  return {
    funding:
      known === null
        ? { ...funding, lastBalanceAtomic: shown }
        : { ...funding, balanceAtomic: shown },
    unsure: false,
  };
}
