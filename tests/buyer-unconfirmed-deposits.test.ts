import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { UPTO_CHANNEL_ACCOUNT, UPTO_PROGRAM } from 'x402-upto-metered';

import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import { DEVNET_GENESIS, DEVNET_USDC } from '@gyblos/config/network';
import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import { buyerSessionPoolChain } from '@gyblos/node/buyer-session-chain';
import { walletRefusal } from '@gyblos/node/buyer-wallet-check';
import { setupRole } from '@gyblos/node/roles';
import { createBuyerObservationRpc } from '@gyblos/payments-upto';
import {
  createBatchBuyer,
  openBatchBuyerBackend,
  type UnconfirmedDeposit,
} from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { sessionRig } from './support/batch-session';

const OPEN_SLOT = 100;
const WALLET = '1500000';
const CHANNEL = 'So11111111111111111111111111111111111111112';
const OTHER_CHANNEL = 'SysvarC1ock11111111111111111111111111111111';

const deposit = (channelId = CHANNEL): UnconfirmedDeposit => ({
  channelId,
  depositAtomic: '1000000',
  openSlot: String(OPEN_SLOT),
});
const channelAccount = (owner: string = UPTO_PROGRAM.id) => ({
  owner,
  executable: false,
  lamports: 1,
  data: ['', 'base64'],
});

interface Chain {
  slot?: unknown;
  amount?: string;
  channels?: Record<string, unknown>;
  accounts?: (value: unknown[]) => unknown[];
}

function chainAnswers(
  { buyer, mint }: { buyer: string; mint: string },
  chain: Chain,
) {
  const token = {
    owner: TOKEN_PROGRAM_ADDRESS,
    executable: false,
    data: {
      program: 'spl-token',
      parsed: {
        type: 'account',
        info: {
          owner: buyer,
          mint,
          state: 'initialized',
          tokenAmount: { amount: chain.amount ?? WALLET, decimals: 6 },
        },
      },
    },
  };
  const calls: { method: string; params: [string[]] }[] = [];
  const answer = async (_url: string, init?: RequestInit) => {
    const { id, method, params } = JSON.parse(String(init?.body)) as {
      id: string;
      method: string;
      params: [string[]];
    };
    const context =
      'slot' in chain ? { slot: chain.slot } : { slot: OPEN_SLOT + 1 };
    if (method !== 'getGenesisHash') calls.push({ method, params });
    const results: Record<string, () => unknown> = {
      getGenesisHash: () => DEVNET_GENESIS,
      getAccountInfo: () => ({ context, value: token }),
      getMultipleAccounts: () => ({
        context,
        value: (chain.accounts ?? ((value) => value))(
          params[0].map((account, index) =>
            index === 0 ? token : (chain.channels?.[account] ?? null),
          ),
        ),
      }),
    };
    return Response.json({ jsonrpc: '2.0', id, result: results[method]!() });
  };
  return { calls, answer };
}

async function wallet(
  t: { after(run: () => Promise<void>): void },
  chain: Chain = {},
) {
  const rig = await sessionRig({ mint: DEVNET_USDC });
  t.after(rig.dispose);
  const { calls, answer } = chainAnswers(rig.terms, chain);
  const backend = openBatchBuyerBackend({
    paths: rig.buyerOptions.paths,
    rpcUrl: 'https://example.invalid',
    rpc: createBuyerObservationRpc('https://example.invalid', answer),
    payer: rig.buyerOptions.payer,
  });
  return {
    methods: () => calls.map(({ method }) => method),
    balance: (unconfirmed?: readonly UnconfirmedDeposit[]) =>
      backend.availableBalance!(
        rig.terms,
        new AbortController().signal,
        unconfirmed,
      ),
  };
}

void test('the wallet balance leaves out a signed deposit that has not landed', async (t) => {
  const w = await wallet(t);
  assert.equal(await w.balance([deposit()]), '500000');
  assert.deepEqual(w.methods(), ['getMultipleAccounts']);
});

void test('a landed deposit is already out of the wallet balance and is not taken twice', async (t) => {
  const w = await wallet(t, {
    amount: '500000',
    channels: { [CHANNEL]: channelAccount() },
  });
  assert.equal(await w.balance([deposit()]), '500000');
  assert.equal(await w.balance([deposit(), deposit(OTHER_CHANNEL)]), '0');
});

void test('an account the payment program does not own is not a landed deposit', async (t) => {
  const w = await wallet(t, {
    channels: { [CHANNEL]: channelAccount(UPTO_PROGRAM.systemProgram) },
  });
  assert.equal(await w.balance([deposit()]), '500000');
});

void test('a missing channel stops holding its deposit once it can no longer open', async (t) => {
  const last = OPEN_SLOT + UPTO_CHANNEL_ACCOUNT.openSlotWindow;
  assert.equal(
    await (await wallet(t, { slot: last })).balance([deposit()]),
    '500000',
  );
  assert.equal(
    await (await wallet(t, { slot: last + 1 })).balance([deposit()]),
    WALLET,
  );
});

void test('without unconfirmed deposits the balance keeps its single account read', async (t) => {
  const w = await wallet(t);
  assert.equal(await w.balance(), WALLET);
  assert.equal(await w.balance([]), WALLET);
  assert.deepEqual(w.methods(), ['getAccountInfo', 'getAccountInfo']);
});

void test('an answer without a usable slot or with a missing account gives no balance', async (t) => {
  for (const slot of [undefined, null, 'later'])
    assert.equal(await (await wallet(t, { slot })).balance([deposit()]), null);
  const accounts = (value: unknown[]) => value.slice(0, 1);
  assert.equal(
    await (await wallet(t, { accounts })).balance([deposit()]),
    null,
  );
});

void test('allocating a second channel passes the deposits still landing to the wallet read', async (t) => {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), 'gyblos-unconfirmed-')),
  );
  t.mock.property(process, 'env', {
    ...process.env,
    GYBLOS_HOME: join(directory, 'home'),
  });
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('the default fetch is not used'),
  );
  const role = await setupRole({ role: P2P_ROLES.BUYER, mint: DEVNET_USDC });
  const rig = await sessionRig({ mint: DEVNET_USDC, depositAtomic: '1000000' });
  const { calls, answer } = chainAnswers(rig.terms, {
    slot: 1,
    amount: WALLET,
  });
  const pool = await buyerSessionPoolChain(
    role,
    undefined,
    async () => rig.buyerOptions.payer,
    answer,
  );
  const buyers: { dispose(): Promise<void> }[] = [];
  t.after(async () => {
    for (const buyer of buyers) await buyer.dispose();
    await pool.dispose();
    await rig.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  const { sellerNodeId } = rig.terms;
  await pool.allocate(rig.terms);
  await pool.begin(sellerNodeId, 'ab'.repeat(16));
  const buyer = await createBatchBuyer({
    ...rig.buyerOptions,
    paths: batchPoolChannelPaths(batchPoolPathsIn(process.env), sellerNodeId),
  });
  buyers.push(buyer);
  await buyer.open();

  await assert.rejects(
    walletRefusal(() =>
      pool.allocate({ ...rig.terms, sellerNodeId: '56'.repeat(32) }),
    ),
    (error) => {
      assert.ok(error instanceof InsufficientWalletBalanceError);
      assert.equal(error.shortfall.balance_atomic, '500000');
      return true;
    },
  );
  const last = calls.at(-1);
  assert.equal(last?.method, 'getMultipleAccounts');
  assert.deepEqual(last?.params[0].slice(1), [buyer.snapshot().channelId]);
});
