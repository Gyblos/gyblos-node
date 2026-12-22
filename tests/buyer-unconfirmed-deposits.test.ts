import assert from 'node:assert/strict';
import { test } from 'node:test';

import { UPTO_CHANNEL_ACCOUNT, UPTO_PROGRAM } from 'x402-upto-metered';

import { DEVNET_GENESIS, DEVNET_USDC } from '@gyblos/config/network';
import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';
import { createBuyerObservationRpc } from '@gyblos/payments-upto';
import {
  openBatchBuyerBackend,
  type UnconfirmedDeposit,
} from '@gyblos/payments-upto/batch-session';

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

async function wallet(
  t: { after(run: () => Promise<void>): void },
  chain: {
    slot?: number;
    amount?: string;
    channels?: Record<string, unknown>;
  } = {},
) {
  const rig = await sessionRig({ mint: DEVNET_USDC });
  t.after(rig.dispose);
  const { buyer, mint } = rig.terms;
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
  const calls: string[] = [];
  const rpc = createBuyerObservationRpc(
    'https://example.invalid',
    async (_url, init) => {
      const request = JSON.parse(String(init.body)) as {
        id: string;
        method: string;
        params: [string[]];
      };
      const { id, method, params } = request;
      const context = { slot: chain.slot ?? OPEN_SLOT + 1 };
      if (method !== 'getGenesisHash') calls.push(method);
      const results: Record<string, () => unknown> = {
        getGenesisHash: () => DEVNET_GENESIS,
        getAccountInfo: () => ({ context, value: token }),
        getMultipleAccounts: () => ({
          context,
          value: params[0].map((account, index) =>
            index === 0 ? token : (chain.channels?.[account] ?? null),
          ),
        }),
      };
      return Response.json({ jsonrpc: '2.0', id, result: results[method]!() });
    },
  );
  const backend = openBatchBuyerBackend({
    paths: rig.buyerOptions.paths,
    rpcUrl: 'https://example.invalid',
    rpc,
    payer: rig.buyerOptions.payer,
  });
  return {
    calls,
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
  assert.deepEqual(w.calls, ['getMultipleAccounts']);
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
  assert.deepEqual(w.calls, ['getAccountInfo', 'getAccountInfo']);
});
