import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MAINNET_RPC_URL } from '@gyblos/config';
import { CHANNEL_SCAN, type ChannelScan } from '@gyblos/desktop/channels-model';
import { solReads, walletScans } from '@gyblos/desktop/channels-scans';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';
import { buyerWalletChannels } from '@gyblos/payments-upto/buyer-funding';

import { moneyChannel, PAYER } from './support/desktop-money-case';
import {
  chainChannel,
  mainnet,
  network,
} from './support/wallet-channels-chain';

const SECOND_MS = 1000;
const open = moneyChannel(false, '0');
const BALANCE = '42';
const { JOURNAL, REUSE, CHANGED, USUAL, FRESH } = CHANNEL_SCAN;

async function scansOf() {
  const row = await chainChannel({ payer: PAYER, salt: 1n, deposit: 7n });
  const state = { now: 0, wallet: PAYER, fails: false, atomic: BALANCE };
  let asked = 0;
  const scans = walletScans({
    now: () => state.now,
    wallet: () => state.wallet,
    scan: async () =>
      buyerWalletChannels(
        PAYER,
        MAINNET_RPC_URL,
        mainnet.usdc,
        async (url, init) => {
          asked++;
          return state.fails
            ? new Response('', { status: 403 })
            : network([row], { atomic: state.atomic }).fetcher(url, init);
        },
      ),
  });
  const list = async (
    rows: Parameters<typeof scans>[0],
    shown: string | null,
    scan: ChannelScan = CHANNEL_SCAN.USUAL,
  ) => (await scans(rows, { scan, shown })).found;
  const reused = async (scan?: ChannelScan) =>
    (await scans([open], { scan: scan ?? CHANNEL_SCAN.USUAL, shown: BALANCE }))
      .reused;
  const calls = async (work: () => Promise<unknown>) => {
    const before = asked;
    await work();
    return asked - before;
  };
  return { list, reused, calls, state };
}

void test('a question reads nothing from the network, and one scan of three calls follows it', async () => {
  const { list, calls } = await scansOf();
  assert.equal(await calls(() => list([open], BALANCE, REUSE)), 0);
  assert.equal(await list([open], BALANCE, REUSE), null);
  assert.equal(await calls(() => list([open], BALANCE)), 3);
  const spent = { ...open, usedAtomic: '5' };
  assert.equal(await calls(() => list([spent], BALANCE, REUSE)), 0);
  assert.equal(
    (await list([spent], BALANCE, REUSE))?.wallet?.balanceAtomic,
    BALANCE,
  );
  assert.equal(await calls(() => list([spent], BALANCE)), 3);
  assert.equal(await calls(() => list([spent], BALANCE)), 0);
});

void test('while the journal and the balance stay the same a reading lasts a minute, or the whole opening', async () => {
  const { list, calls, state } = await scansOf();
  await list([open], BALANCE);
  const opening = { ...moneyChannel(true), channelId: 'opening' };
  for (state.now = 0; state.now < 60 * SECOND_MS; state.now += 10 * SECOND_MS)
    assert.equal(await calls(() => list([open], BALANCE)), 0);
  assert.equal(await calls(() => list([open, opening], BALANCE)), 0);
  assert.equal(await calls(() => list([open], BALANCE)), 3);
});

void test('a changed balance, journal or wallet is scanned at once and never reuses the reading', async () => {
  const { list, calls, state } = await scansOf();
  await list([open], BALANCE);
  assert.equal(await calls(() => list([open], '41')), 3);
  const recharged = { ...open, depositAtomic: '2000000' };
  assert.equal(await list([recharged], BALANCE, REUSE), null);
  assert.equal(await calls(() => list([recharged], BALANCE)), 3);
  const closed = { ...recharged, state: BUYER_CHANNEL_STATES.CLOSED };
  assert.equal(await list([closed], BALANCE, REUSE), null);
  assert.equal(await calls(() => list([closed], BALANCE)), 3);
  state.wallet = 'another wallet';
  assert.equal(await list([closed], BALANCE, REUSE), null);
  assert.equal(await calls(() => list([closed], BALANCE)), 3);
});

void test('a refused or mismatched scan is repeated less and less often, and lists share one scan', async () => {
  const { list, calls, state } = await scansOf();
  state.fails = true;
  const scanned: number[] = [];
  for (state.now = 0; state.now < 180 * SECOND_MS; state.now += 10 * SECOND_MS)
    if ((await calls(() => list([open], BALANCE))) > 0)
      scanned.push(state.now / SECOND_MS);
  assert.deepEqual(scanned, [0, 10, 30, 70, 130]);
  state.fails = false;
  state.now += 60 * SECOND_MS;
  const together = () =>
    Promise.all([list([open], BALANCE), list([open], BALANCE)]);
  assert.equal(await calls(together), 3);
});

void test('a look at the journal alone reads nothing and asks for no later scan', async () => {
  const { list, calls } = await scansOf();
  assert.equal(await calls(() => list([open], BALANCE, JOURNAL)), 0);
  assert.equal(await calls(() => list([open], BALANCE)), 3);
  assert.equal(await list([open], BALANCE, JOURNAL), null);
  assert.equal(await calls(() => list([open], BALANCE)), 0);
});

void test('while an answer arrives each changed balance is scanned once, and one scan follows the end', async () => {
  const { list, calls, state } = await scansOf();
  await list([open], BALANCE);
  state.now = 90 * SECOND_MS;
  assert.equal(await calls(() => list([open], BALANCE, CHANGED)), 0);
  state.atomic = '41';
  assert.equal(await calls(() => list([open], '41', REUSE)), 0);
  assert.equal(await calls(() => list([open], '41', CHANGED)), 3);
  state.now += 90 * SECOND_MS;
  assert.equal(await calls(() => list([open], '41', CHANGED)), 0);
  assert.equal(await calls(() => list([open], '40', CHANGED)), 3);
  assert.equal(await calls(() => list([open], BALANCE, USUAL)), 3);
  assert.equal(await calls(() => list([open], BALANCE, USUAL)), 0);
});

void test('a scan that fails or comes late during an answer is asked again, less and less often, until it matches', async () => {
  for (const fails of [true, false]) {
    const { list, calls, state } = await scansOf();
    await list([open], BALANCE);
    state.fails = fails;
    const scanned: number[] = [];
    for (; state.now < 120 * SECOND_MS; state.now += 10 * SECOND_MS)
      if ((await calls(() => list([open], '41', CHANGED))) > 0)
        scanned.push(state.now / SECOND_MS);
    assert.deepEqual(scanned, [0, 10, 30, 70]);
    state.fails = false;
    state.atomic = '41';
    state.now += 60 * SECOND_MS;
    assert.equal(await calls(() => list([open], '41', CHANGED)), 3);
    state.now += 90 * SECOND_MS;
    assert.equal(await calls(() => list([open], '41', CHANGED)), 0);
  }
});

void test('a pressed Refresh scans again at once unless a scan is running, and only a new failure is new', async () => {
  const { list, reused, calls, state } = await scansOf();
  state.fails = true;
  assert.equal(await reused(), false);
  assert.equal(await reused(), true);
  assert.equal(await reused(REUSE), true);
  state.fails = false;
  assert.equal(await calls(() => list([open], BALANCE, FRESH)), 3);
  assert.equal(await calls(() => list([open], BALANCE, FRESH)), 3);
  const together = () =>
    Promise.all([list([open], BALANCE, FRESH), list([open], BALANCE, FRESH)]);
  assert.equal(await calls(together), 3);
});

void test('the SOL balance of the last list is reused while a question runs', async () => {
  let reads = 0;
  let wallet = PAYER;
  const sol = solReads({
    read: async () => String(++reads),
    wallet: () => wallet,
  });
  assert.equal(await sol(REUSE), null);
  assert.equal(await sol(USUAL), '1');
  assert.equal(await sol(REUSE), '1');
  assert.equal(await sol(CHANGED), '1');
  assert.equal(await sol(JOURNAL), '1');
  wallet = 'another wallet';
  assert.equal(await sol(REUSE), null);
  assert.equal(await sol(USUAL), '2');
});
