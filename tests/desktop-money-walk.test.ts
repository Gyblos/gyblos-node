import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MAINNET } from '@gyblos/config/network';
import { requestBuyerFundingRefresh } from '@gyblos/desktop/buyer-funding-refresh';
import {
  channelsOverviewView,
  openingChannelsAtomic,
  walletChannelsAtomic,
} from '@gyblos/desktop/channel-rows';
import { channelsAsRead } from '@gyblos/desktop/channels-as-read';
import type {
  ChannelRead,
  DesktopChannel,
  DesktopChannelList,
} from '@gyblos/desktop/channels-model';
import { walletScans } from '@gyblos/desktop/channels-scans';
import { composerFigures } from '@gyblos/desktop/composer-funding';
import { countedOnce } from '@gyblos/desktop/opening-money';
import {
  QUESTION_PHASE,
  setQuestionPhase,
} from '@gyblos/desktop/question-phase';
import { readBeside } from '@gyblos/desktop/read-beside';
import {
  observeBuyerFunding,
  openingMoney,
} from '@gyblos/desktop/use-buyer-funding';
import { listDesktopChannels } from '@gyblos/desktop/use-opening-money';
import { BUYER_CHANNEL_STATES as STATE } from '@gyblos/node/constants';

import { moneyChannel } from './support/desktop-money-case';

const WALKS = 20_000;
const STEPS = 30;
const FREE = 1_000_000_000n;
const UNITS = 1_000_000;
const LONGEST_WAIT_MS = 40_000;
const PHASES = [
  QUESTION_PHASE.NONE,
  QUESTION_PHASE.NONE,
  QUESTION_PHASE.SENDING,
  QUESTION_PHASE.ANSWERING,
];

type Channel = {
  id: string;
  own: boolean;
  onChain: boolean;
  returned: boolean;
  deposit: bigint;
  settled: bigint;
  used: bigint;
  recorded: bigint;
  pending: boolean;
  closing: boolean;
  settling: boolean;
  closed: boolean;
};
type World = { free: bigint; channels: Channel[] };
type Random = (below: number) => number;

function seeded(seed: number): Random {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}
const some = (random: Random, atMost: bigint) =>
  1n + BigInt(random(Number(atMost)));
const isOpen = (row: Channel) => row.onChain && !row.pending && !row.closing;

let created = 0;
function opened(own: boolean, deposit: bigint): Channel {
  return {
    id: 'channel-' + ++created,
    own,
    onChain: !own,
    returned: false,
    deposit,
    settled: 0n,
    used: 0n,
    recorded: deposit,
    pending: own,
    closing: false,
    settling: false,
    closed: false,
  };
}

function spend(world: World, random: Random, take: (amount: bigint) => void) {
  if (world.free < 2n) return;
  const amount = random(4) === 0 ? world.free : some(random, world.free);
  take(amount);
}
function change(
  world: World,
  random: Random,
  fits: (row: Channel) => boolean,
  apply: (row: Channel) => void,
) {
  const rows = world.channels.filter(fits);
  const row = rows[random(rows.length)];
  if (row) apply(row);
}

const TRANSITIONS: ((world: World, random: Random) => void)[] = [
  (world, random) =>
    spend(world, random, (amount) => {
      if (!world.channels.some((row) => row.pending && !row.closed))
        world.channels.push(opened(true, amount));
    }),
  (world, random) =>
    change(
      world,
      random,
      (row) =>
        row.pending &&
        !row.closed &&
        !row.onChain &&
        !row.returned &&
        row.deposit <= world.free,
      (row) => {
        world.free -= row.deposit;
        row.onChain = true;
      },
    ),
  (world, random) =>
    change(
      world,
      random,
      (row) => row.pending && row.onChain,
      (row) => {
        row.pending = false;
      },
    ),
  (world, random) =>
    change(
      world,
      random,
      (row) => row.pending && !row.onChain,
      (row) => {
        row.closed = true;
      },
    ),
  (world, random) =>
    change(
      world,
      random,
      (row) => row.own && isOpen(row) && row.recorded > row.used,
      (row) => {
        row.used += some(random, row.recorded - row.used);
      },
    ),
  (world, random) =>
    change(world, random, isOpen, (row) => {
      row.settled = row.used;
    }),
  (world, random) =>
    spend(world, random, (amount) =>
      change(world, random, isOpen, (row) => {
        world.free -= amount;
        row.deposit += amount;
      }),
    ),
  (world, random) =>
    change(
      world,
      random,
      (row) => isOpen(row) && row.recorded < row.deposit,
      (row) => {
        row.recorded = row.deposit;
      },
    ),
  (world, random) =>
    change(
      world,
      random,
      (row) => row.onChain,
      (row) => {
        world.free += row.deposit - row.used;
        row.onChain = false;
        row.returned = true;
      },
    ),
  (world, random) =>
    change(
      world,
      random,
      (row) => row.own && isOpen(row) && row.recorded === row.deposit,
      (row) => {
        row.closing = true;
      },
    ),
  (world, random) =>
    change(
      world,
      random,
      (row) => row.own && !row.onChain && !row.pending,
      (row) => {
        row.closed ||= row.settling;
        row.settling = true;
      },
    ),
  (world, random) =>
    spend(world, random, (amount) => {
      world.free -= amount;
      world.channels.push(opened(false, amount));
    }),
];

const total = ({ free, channels }: World) =>
  channels
    .filter((row) => row.onChain)
    .reduce((sum, row) => sum + row.deposit - row.used, free);

function stateOf(row: Channel) {
  if (row.closed) return STATE.CLOSED;
  if (row.pending) return STATE.OPENING;
  return row.closing || row.settling ? STATE.RETURNING : STATE.OPEN;
}
const journalRow = (row: Channel): DesktopChannel => ({
  ...moneyChannel(row.pending, String(row.used)),
  sellerNodeId: row.id,
  channelId: row.id,
  depositAtomic: String(row.recorded),
  refundSettled: row.settling,
  returnsAtomic: String(row.recorded - row.used),
  state: stateOf(row),
});

const UNKNOWN = null;
const atomic = (digits: string | null) =>
  digits === null || !/^\d/.test(digits)
    ? UNKNOWN
    : [...digits.matchAll(/[\d.]+/g)].reduce(
        (sum, [figure]) => sum + BigInt(Math.round(Number(figure) * UNITS)),
        0n,
      );

function figures(
  funding: Awaited<ReturnType<typeof observeBuyerFunding>>['funding'],
  list: DesktopChannelList | null,
) {
  const { funding: counted } = countedOnce(funding, openingMoney().snapshot());
  const beside = readBeside(list, funding);
  const held = list && beside ? walletChannelsAtomic(list) : null;
  const chat = composerFigures({
    balanceAtomic: counted?.balanceAtomic ?? null,
    lastBalanceAtomic: counted?.lastBalanceAtomic ?? null,
    heldAtomic: held === null ? null : String(held),
    openingAtomic: list && String(openingChannelsAtomic(list.channels)),
    cap: null,
    blocked: false,
  });
  const billing = channelsOverviewView(list, false, funding);
  return {
    total: atomic(chat.total),
    available: atomic(chat.available),
    inChannels: atomic(chat.held),
    billing: atomic(billing.held),
  };
}

const bridge: {
  desktopChannels: { list(read: ChannelRead): Promise<DesktopChannelList> };
  desktopFunding: { balance(): Promise<unknown> };
} = {
  desktopChannels: { list: () => assert.fail('no walk') },
  desktopFunding: { balance: () => assert.fail('no walk') },
};

async function walk(seed: number, random: Random) {
  const payer = 'wallet-' + seed;
  const world: World = { free: FREE, channels: [] };
  const past = [structuredClone(world)];
  const seen = () => past.at(-1 - random(Math.min(past.length, 3)))!;
  let list: DesktopChannelList | null = null;
  let funding: Awaited<ReturnType<typeof observeBuyerFunding>>['funding'] =
    null;
  let truth = total(world);
  let shown = 0;
  openingMoney().follow(payer);
  bridge.desktopFunding.balance = () =>
    Promise.resolve({
      payer,
      network: MAINNET,
      balanceAtomic: String(seen().free),
      faucetAvailable: false,
      channelRemainingAtomic: null,
    });
  let clock = 0;
  const scans = walletScans({
    now: () => (clock += random(LONGEST_WAIT_MS)),
    wallet: () => payer,
    scan: () => {
      const read = seen();
      if (random(8) === 0) return Promise.resolve(null);
      return Promise.resolve({
        wallet: { payer, balanceAtomic: String(read.free) },
        returned: read.channels
          .filter((row) => row.returned)
          .map((row) => row.id),
        channels: read.channels
          .filter((row) => row.onChain)
          .map((row) => ({
            channelId: row.id,
            depositAtomic: String(row.deposit),
            heldAtomic: String(row.deposit - row.settled),
          })),
      });
    },
  });
  bridge.desktopChannels.list = async (asked) => {
    const channels = world.channels.filter((row) => row.own).map(journalRow);
    const { found, reused } = await scans(channels, asked);
    const reading = found && channelsAsRead(channels, found);
    truth = total(world);
    return {
      channels,
      solLamports: null,
      ...(reading && { ...reading, wallet: found.wallet }),
      ...(reused && { reused }),
    };
  };
  const path: string[] = [];
  for (let step = 0; step < STEPS; step++) {
    const chosen = random(TRANSITIONS.length + 6);
    const transition = TRANSITIONS[chosen];
    if (transition) {
      transition(world, random);
      past.push(structuredClone(world));
    } else if (chosen % 2 === 0) {
      setQuestionPhase(PHASES[random(PHASES.length)]!);
      if (random(4) === 0) requestBuyerFundingRefresh();
      const read = await listDesktopChannels();
      read.count();
      list = read.list;
    } else ({ funding } = await observeBuyerFunding(payer));
    path.push(transition ? String(chosen) : chosen % 2 ? 'balance' : 'list');
    const now = figures(funding, list);
    const where = 'walk ' + seed + ': ' + path.join(' ');
    if (now.total !== UNKNOWN) {
      shown++;
      assert.equal(now.total, truth, where);
    }
    const { available, inChannels, billing } = now;
    if (available === UNKNOWN) continue;
    for (const channels of [inChannels, billing])
      if (channels !== UNKNOWN) assert.ok(available + channels <= truth, where);
  }
  return shown;
}

void test('over every transition Total is right or absent and no USDC is in two figures', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const page = { window: bridge, document: { hidden: false } };
  for (const [name, value] of Object.entries(page))
    Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => {
    for (const name of Object.keys(page))
      Reflect.deleteProperty(globalThis, name);
  });
  let shown = 0;
  for (let seed = 1; seed <= WALKS; seed++)
    shown += await walk(seed, seeded(seed));
  assert.ok(shown > (WALKS * STEPS) / 5, 'Total was shown ' + shown);
});
