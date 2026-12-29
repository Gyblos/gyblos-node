import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import {
  address,
  getAddressEncoder,
  getArrayEncoder,
  getBase64Decoder,
  getI64Encoder,
  getStructEncoder,
  getU8Encoder,
  getU32Encoder,
  getU64Encoder,
} from '@solana/kit';
import { findPaymentChannelPda } from '@x402/svm';
import { UPTO_CHANNEL_ACCOUNT, UPTO_PROGRAM } from 'x402-upto-metered';

import { MAINNET_RPC_URL } from '@gyblos/config';
import { solanaChain } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import {
  channelMoneyKey,
  channelsOverviewView,
  walletChannelsAtomic,
} from '@gyblos/desktop/channel-rows';
import { desktopChannelList } from '@gyblos/desktop/channels-list';
import {
  DESKTOP_CHANNELS,
  parseDesktopChannels,
} from '@gyblos/desktop/channels-model';
import { composerFigures } from '@gyblos/desktop/composer-funding';
import { listOtherWalletChannels } from '@gyblos/node/buyer-channels';
import { setupRole } from '@gyblos/node/roles';
import { buyerChannelDeposits } from '@gyblos/payments-upto/buyer-funding';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { moneyChannel, OTHER_PAYER, PAYER } from './support/desktop-money-case';

const mainnet = solanaChain(SOLANA_NETWORKS.MAINNET);
const { OPEN, SEALED, CLOSING, DISTRIBUTED } = UPTO_CHANNEL_ACCOUNT.statuses;
const ACCOUNT_BYTES = 256;
const channelBytes = getStructEncoder([
  ['discriminator', getU8Encoder()],
  ['version', getU8Encoder()],
  ['bump', getU8Encoder()],
  ['status', getU8Encoder()],
  ['salt', getU64Encoder()],
  ['deposit', getU64Encoder()],
  ['settled', getU64Encoder()],
  ['payoutWatermark', getU64Encoder()],
  ['closureStartedAt', getI64Encoder()],
  ['payerWithdrawnAt', getI64Encoder()],
  ['gracePeriod', getU32Encoder()],
  ['distributionHash', getArrayEncoder(getU8Encoder(), { size: 32 })],
  ['payer', getAddressEncoder()],
  ['payee', getAddressEncoder()],
  ['authorizedSigner', getAddressEncoder()],
  ['mint', getAddressEncoder()],
  ['rentPayer', getAddressEncoder()],
  ['openSlot', getU64Encoder()],
]);

async function chainChannel({
  payer,
  salt,
  deposit,
  settled = 0n,
  status = OPEN,
  mint = mainnet.usdc,
  payerWithdrawnAt = 0n,
}: {
  payer: string;
  salt: bigint;
  deposit: bigint;
  settled?: bigint;
  status?: number;
  mint?: string;
  payerWithdrawnAt?: bigint;
}) {
  const bytes = channelBytes.encode({
    discriminator: 1,
    version: 1,
    bump: 255,
    status,
    salt,
    deposit,
    settled,
    payoutWatermark: 0n,
    closureStartedAt: 0n,
    payerWithdrawnAt,
    gracePeriod: 900,
    distributionHash: Array.from({ length: 32 }, () => 0),
    payer: address(payer),
    payee: address(PAYER),
    authorizedSigner: address(PAYER),
    mint: address(mint),
    rentPayer: address(OTHER_PAYER),
    openSlot: 1n,
  });
  assert.equal(bytes.length, ACCOUNT_BYTES);
  return {
    pubkey: await findPaymentChannelPda({
      payer,
      payee: PAYER,
      mint,
      authorizedSigner: PAYER,
      salt,
      openSlot: 1n,
    }),
    account: {
      owner: UPTO_PROGRAM.id,
      data: [getBase64Decoder().decode(bytes), 'base64'],
      executable: false,
      lamports: 1,
      rentEpoch: 0,
      space: ACCOUNT_BYTES,
    },
  };
}
type ChainChannel = Awaited<ReturnType<typeof chainChannel>>;

function network(
  rows: readonly ChainChannel[],
  genesis: string = mainnet.genesis,
) {
  const calls: { method: string; params: unknown }[] = [];
  const fetcher = async (_url: string, init?: RequestInit) => {
    const {
      id,
      method,
      params,
    }: { id: string; method: string; params: unknown } = JSON.parse(
      String(init?.body),
    );
    calls.push({ method, params });
    return Response.json({
      jsonrpc: '2.0',
      id,
      result: method === 'getGenesisHash' ? genesis : rows,
    });
  };
  return { calls, fetcher };
}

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
  const { calls, fetcher } = network(rows);
  const found = await buyerChannelDeposits(
    PAYER,
    MAINNET_RPC_URL,
    mainnet.usdc,
    fetcher,
  );
  assert.deepEqual(
    found,
    [999_702, 980_000, 500].map((held, index) => ({
      channelId: rows[index]!.pubkey,
      heldAtomic: String(held),
    })),
  );
  const scans = calls.filter((call) => call.method === 'getProgramAccounts');
  assert.equal(scans.length, 1);
  assert.match(
    JSON.stringify(scans[0]?.params),
    new RegExp('"bytes":"' + PAYER + '"[^}]*"offset":88'),
  );
});

void test('a refused, failed or foreign network read is unknown, never an empty wallet', async () => {
  const read = (fetcher: ReturnType<typeof network>['fetcher']) =>
    buyerChannelDeposits(PAYER, MAINNET_RPC_URL, mainnet.usdc, fetcher);
  assert.equal(await read(async () => new Response('', { status: 403 })), null);
  assert.equal(
    await read(async () => {
      throw new TypeError('fetch failed');
    }),
    null,
  );
  assert.equal(await read(network([], 'another chain').fetcher), null);
  assert.deepEqual(await read(network([]).fetcher), []);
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
  const found = await listOtherWalletChannels(
    environment,
    network([opened]).fetcher,
  );
  assert.deepEqual(found, [{ channelId: opened.pubkey, heldAtomic: '988226' }]);
  assert.equal(
    await listOtherWalletChannels(
      environment,
      async () => new Response('', { status: 403 }),
    ),
    null,
  );
});

void test('a home without a buyer wallet has no channels elsewhere and asks the network nothing', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyb-wallet-channels-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  assert.deepEqual(
    await listOtherWalletChannels({ GYBLOS_HOME: home }, () =>
      assert.fail('no wallet, no read'),
    ),
    [],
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

void test('a channel that leaves the wallet elsewhere asks for a newer balance', () => {
  const list = { channels: [own], solLamports: null };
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
  const found = [elsewhere(other)];
  assert.deepEqual(
    await desktopChannelList({ ...options, elsewhere: async () => found }),
    { channels: [], solLamports: null, elsewhere: found },
  );
  const many = Array.from({ length: DESKTOP_CHANNELS.MAX_ELSEWHERE + 1 }, () =>
    elsewhere(other),
  );
  for (const unread of [
    async () => null,
    async () => many,
    () => Promise.reject(new Error('synthetic canary')),
  ])
    assert.deepEqual(
      await desktopChannelList({ ...options, elsewhere: unread }),
      { channels: [], solLamports: null },
    );
});

void test('the window accepts only well-formed channels from elsewhere', () => {
  const list = { channels: [own], solLamports: null };
  const good = { ...list, elsewhere: [elsewhere(other)] };
  assert.deepEqual(parseDesktopChannels(good), good);
  assert.deepEqual(parseDesktopChannels(list), list);
  for (const bad of [
    null,
    'x',
    [{ channelId: 'nope', heldAtomic: '1' }],
    [{ channelId: OTHER_PAYER, heldAtomic: '-1' }],
    [{ ...elsewhere(other), extra: 1 }],
  ])
    assert.equal(parseDesktopChannels({ ...list, elsewhere: bad }), null);
});
