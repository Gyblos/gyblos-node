import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MAINNET_RPC_URL } from '@gyblos/config';
import { walletScans } from '@gyblos/desktop/channels-scans';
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

async function scansOf() {
  const row = await chainChannel({ payer: PAYER, salt: 1n, deposit: 7n });
  const chain = network([row], { atomic: BALANCE });
  const state = { now: 0, wallet: PAYER, fails: false };
  const list = walletScans({
    now: () => state.now,
    wallet: () => state.wallet,
    scan: async () =>
      buyerWalletChannels(
        PAYER,
        MAINNET_RPC_URL,
        mainnet.usdc,
        state.fails
          ? async () => {
              chain.calls.push({ method: 'refused', params: null });
              return new Response('', { status: 403 });
            }
          : chain.fetcher,
      ),
  });
  const calls = async (work: () => Promise<unknown>) => {
    const before = chain.calls.length;
    await work();
    return chain.calls.length - before;
  };
  return { list, calls, state };
}

void test('a question reads nothing from the network, and one scan of three calls follows it', async () => {
  const { list, calls } = await scansOf();
  assert.equal(await calls(() => list([open], undefined)), 0);
  assert.equal(await list([open]), null);
  assert.equal(await calls(() => list([open], BALANCE)), 3);
  const spent = { ...open, usedAtomic: '5' };
  assert.equal(await calls(() => list([spent])), 0);
  assert.equal((await list([spent]))?.wallet?.balanceAtomic, BALANCE);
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
  assert.equal(await list([recharged]), null);
  assert.equal(await calls(() => list([recharged], BALANCE)), 3);
  const closed = { ...recharged, state: BUYER_CHANNEL_STATES.CLOSED };
  assert.equal(await list([closed]), null);
  assert.equal(await calls(() => list([closed], BALANCE)), 3);
  state.wallet = 'another wallet';
  assert.equal(await list([closed]), null);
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
