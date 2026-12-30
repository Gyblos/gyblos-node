import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { UPTO_CHANNEL_ACCOUNT } from 'x402-upto-metered';

import { MAINNET_RPC_URL, TIMEOUTS } from '@gyblos/config';
import {
  channelMoneyKey,
  channelsOverviewView,
  unreadPollMs,
  walletChannelsAtomic,
} from '@gyblos/desktop/channel-rows';
import { channelsAsRead } from '@gyblos/desktop/channels-as-read';
import { desktopChannelList } from '@gyblos/desktop/channels-list';
import {
  DESKTOP_CHANNELS,
  parseDesktopChannels,
  type DesktopChannel,
} from '@gyblos/desktop/channels-model';
import { composerFigures } from '@gyblos/desktop/composer-funding';
import { readWalletChannels } from '@gyblos/node/buyer-channels';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';
import { setupRole } from '@gyblos/node/roles';
import { buyerWalletChannels } from '@gyblos/payments-upto/buyer-funding';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { moneyChannel, OTHER_PAYER, PAYER } from './support/desktop-money-case';
import {
  chainChannel,
  mainnet,
  network,
} from './support/wallet-channels-chain';

const { SEALED, CLOSING, DISTRIBUTED } = UPTO_CHANNEL_ACCOUNT.statuses;

void test('one read finds every channel of the wallet that still holds a deposit', async () => {
  const rows = await Promise.all([
    chainChannel({ payer: PAYER, salt: 1n, deposit: 999_702n }),
    chainChannel({
      payer: PAYER,
      salt: 2n,
      deposit: 988_226n,
      settled: 8_226n,
      status: CLOSING,
    }),
    chainChannel({ payer: PAYER, salt: 3n, deposit: 500n, status: SEALED }),
    chainChannel({ payer: PAYER, salt: 4n, deposit: 7n, status: DISTRIBUTED }),
    chainChannel({ payer: OTHER_PAYER, salt: 5n, deposit: 11n }),
    chainChannel({ payer: PAYER, salt: 6n, deposit: 13n, mint: OTHER_PAYER }),
    chainChannel({
      payer: PAYER,
      salt: 7n,
      deposit: 17n,
      status: SEALED,
      payerWithdrawnAt: 1n,
    }),
  ]);
  const { calls, fetcher } = network(rows, { atomic: '42' });
  const found = await buyerWalletChannels(
    PAYER,
    MAINNET_RPC_URL,
    mainnet.usdc,
    fetcher,
  );
  assert.deepEqual(found, {
    returned: [],
    wallet: { payer: PAYER, balanceAtomic: '42' },
    channels: [
      [999_702, 999_702],
      [988_226, 980_000],
      [500, 500],
    ].map(([deposit, held], index) => ({
      channelId: rows[index]!.pubkey,
      depositAtomic: String(deposit),
      heldAtomic: String(held),
    })),
  });
  const together = calls.filter(
    (call) => call.method === 'getMultipleAccounts',
  );
  assert.equal(together.length, 1);
  const scans = calls.filter((call) => call.method === 'getProgramAccounts');
  assert.equal(scans.length, 1);
  assert.match(
    JSON.stringify(scans[0]?.params),
    new RegExp('"bytes":"' + PAYER + '"[^}]*"offset":88'),
  );
});

void test('a refused, failed or foreign network read is unknown, never an empty wallet', async () => {
  const read = (fetcher: ReturnType<typeof network>['fetcher']) =>
    buyerWalletChannels(PAYER, MAINNET_RPC_URL, mainnet.usdc, fetcher);
  assert.equal(await read(async () => new Response('', { status: 403 })), null);
  assert.equal(
    await read(async () => {
      throw new TypeError('fetch failed');
    }),
    null,
  );
  assert.equal(
    await read(network([], { genesis: 'another chain' }).fetcher),
    null,
  );
  const empty = {
    wallet: { payer: PAYER, balanceAtomic: '0' },
    returned: [],
    channels: [],
  };
  assert.deepEqual(await read(network([]).fetcher), empty);
  const impossible = await chainChannel({
    payer: PAYER,
    salt: 8n,
    deposit: 1n,
    settled: 2n,
  });
  assert.equal(await read(network([impossible]).fetcher), null);
});

async function buyerHome(t: TestContext) {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), 'gyb-wallet-channels-')),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: join(directory, 'profile') };
  t.mock.property(process, 'env', {
    ...process.env,
    ...environment,
    GYBLOS_RPC_URL: MAINNET_RPC_URL,
  });
  const role = await setupRole({ role: P2P_ROLES.BUYER, mint: mainnet.usdc });
  assert.ok(role.role === P2P_ROLES.BUYER);
  return { environment, payer: role.buyer };
}

void test('a profile with an empty journal lists the channels its wallet opened from another one', async (t) => {
  const { environment, payer } = await buyerHome(t);
  const opened = await chainChannel({ payer, salt: 9n, deposit: 988_226n });
  const found = await readWalletChannels(
    environment,
    network([opened], { payer }).fetcher,
  );
  assert.deepEqual(found, {
    wallet: { payer, balanceAtomic: '0' },
    channels: [
      {
        channelId: opened.pubkey,
        depositAtomic: '988226',
        heldAtomic: '988226',
      },
    ],
    returned: [],
  });
  assert.equal(
    await readWalletChannels(
      environment,
      async () => new Response('', { status: 403 }),
    ),
    null,
  );
});

void test('finished channels never use up the places of the open ones', async () => {
  const finished = await Promise.all(
    Array.from({ length: DESKTOP_CHANNELS.MAX_ELSEWHERE }, (_, index) =>
      chainChannel({
        payer: PAYER,
        salt: BigInt(index),
        deposit: 1n,
        status: DISTRIBUTED,
      }),
    ),
  );
  const open = await chainChannel({ payer: PAYER, salt: 999n, deposit: 5n });
  const found = await buyerWalletChannels(
    PAYER,
    MAINNET_RPC_URL,
    mainnet.usdc,
    network([...finished, open]).fetcher,
  );
  assert.deepEqual(found?.channels, [
    { channelId: open.pubkey, depositAtomic: '5', heldAtomic: '5' },
  ]);
});

void test('a search that never answers is unread after its limit', async () => {
  const started = performance.now();
  const found = await buyerWalletChannels(
    PAYER,
    MAINNET_RPC_URL,
    mainnet.usdc,
    () => new Promise(() => {}),
  );
  assert.equal(found, null);
  assert.ok(performance.now() - started < TIMEOUTS.rpc / 2);
});

void test('a home without a buyer wallet has no channels elsewhere and asks the network nothing', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyb-wallet-channels-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  assert.deepEqual(
    await readWalletChannels({ GYBLOS_HOME: home }, () =>
      assert.fail('no wallet, no read'),
    ),
    { wallet: null, channels: [], returned: [] },
  );
});

const own = { ...moneyChannel(false, '425'), depositAtomic: '999702' };
const other = {
  ...moneyChannel(false, '0'),
  channelId: OTHER_PAYER,
  depositAtomic: '988226',
};
const elsewhere = (row: typeof own) => ({
  channelId: row.channelId,
  heldAtomic: row.depositAtomic,
});
const total = (list: Parameters<typeof walletChannelsAtomic>[0]) => {
  const held = walletChannelsAtomic(list);
  return composerFigures({
    balanceAtomic: '0',
    heldAtomic: held === null ? null : String(held),
    cap: null,
    blocked: false,
  });
};

void test('two apps with the same wallet show the same Total, whoever opened each channel', () => {
  const unspent = { ...own, usedAtomic: '0' };
  const first = total({ channels: [unspent], elsewhere: [elsewhere(other)] });
  const second = total({ channels: [other], elsewhere: [elsewhere(unspent)] });
  assert.equal(first.total, '1.987928');
  assert.deepEqual(first, second);
  const spent = total({ channels: [own], elsewhere: [elsewhere(other)] });
  assert.equal(spent.total, '1.987503');
  assert.equal(spent.held, '1.987503');
});

void test('channels that were not read leave Total and the open channels unknown, never lower', () => {
  const figures = total({ channels: [own] });
  assert.equal(figures.total, null);
  assert.equal(figures.held, null);
  const view = channelsOverviewView(
    { channels: [own], solLamports: null },
    false,
  );
  assert.equal(view.held, null);
  assert.equal(view.detail, 'Not available yet');
  const waits = channelsOverviewView(
    { channels: [own], solLamports: null, waits: true },
    false,
  );
  assert.equal(waits.detail, 'Checking channels…');
});

void test('Billing counts and adds every channel of the wallet', () => {
  const view = channelsOverviewView(
    { channels: [own], elsewhere: [elsewhere(other)], solLamports: null },
    false,
  );
  assert.equal(view.held, '1.987503');
  assert.equal(view.detail, '2 channels');
  assert.equal(view.row, '2 channels, 1.987503 USDC held for sellers');
});

void test('a channel elsewhere that leaves or is recharged asks for a newer balance', () => {
  const list = { channels: [own], solLamports: null };
  const recharged = { ...elsewhere(other), heldAtomic: '1988226' };
  assert.notEqual(
    channelMoneyKey({ ...list, elsewhere: [elsewhere(other)] }),
    channelMoneyKey({ ...list, elsewhere: [recharged] }),
  );
  assert.notEqual(
    channelMoneyKey({ ...list, elsewhere: [elsewhere(other)] }),
    channelMoneyKey({ ...list, elsewhere: [] }),
  );
});

void test('the channel list leaves out what the network did not answer', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyb-wallet-channels-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const options = {
    environment: { GYBLOS_HOME: home },
    now: () => 0,
    solLamports: async () => null,
    requested: async () => new Set<string>(),
  };
  const wallet = { payer: PAYER, balanceAtomic: '7' };
  const { depositAtomic } = other;
  const found = {
    wallet,
    channels: [{ ...elsewhere(other), depositAtomic }],
    returned: [],
  };
  assert.deepEqual(
    await desktopChannelList({
      ...options,
      reading: async () => ({ found, reused: false }),
    }),
    {
      channels: [],
      solLamports: null,
      elsewhere: [elsewhere(other)],
      wallet,
    },
  );
  const unread = async () => ({ found: null, reused: true });
  assert.deepEqual(await desktopChannelList({ ...options, reading: unread }), {
    channels: [],
    solLamports: null,
    reused: true,
  });
});

void test('the journal is read after the network answers, so one list never mixes two journals', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyb-wallet-channels-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const order: string[] = [];
  await desktopChannelList({
    environment: { GYBLOS_HOME: home },
    now: () => order.push('journal'),
    solLamports: async () => null,
    requested: async () => new Set<string>(),
    reading: async () => {
      await setImmediate();
      order.push('network');
      return { found: null, reused: false };
    },
  });
  assert.deepEqual(order, ['journal', 'network', 'journal']);
});

void test('a search that keeps failing is repeated less and less often', () => {
  assert.deepEqual(
    [1, 2, 3, 6, 100].map(unreadPollMs),
    [10_000, 20_000, 40_000, 300_000, 300_000],
  );
});

void test('a malformed answer from elsewhere is dropped and never hides the channels of this app', () => {
  const list = { channels: [own], solLamports: null };
  const read = {
    elsewhere: [elsewhere(other)],
    wallet: { payer: PAYER, balanceAtomic: '7' },
  };
  const good = { ...list, ...read };
  assert.deepEqual(parseDesktopChannels(good), good);
  assert.deepEqual(parseDesktopChannels(list), list);
  for (const bad of [
    null,
    'x',
    [{ channelId: 'nope', heldAtomic: '1' }],
    [{ channelId: OTHER_PAYER, heldAtomic: '-1' }],
    [{ ...elsewhere(other), extra: 1 }],
    Array.from({ length: DESKTOP_CHANNELS.MAX_ELSEWHERE + 1 }, () =>
      elsewhere(other),
    ),
  ])
    assert.deepEqual(parseDesktopChannels({ ...good, elsewhere: bad }), list);
  assert.deepEqual(
    parseDesktopChannels({
      ...good,
      wallet: { payer: PAYER, balanceAtomic: '-1' },
    }),
    list,
  );
});
