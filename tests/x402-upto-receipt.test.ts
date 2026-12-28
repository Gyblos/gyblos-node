import assert from 'node:assert/strict';
import test from 'node:test';

import { getBase58Decoder } from '@solana/kit';
import {
  createUptoReceiptReader,
  UPTO_ERROR_CODES,
  UptoError,
  type UptoTransactionRpc,
} from 'x402-upto-metered';

import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';

import { escrowRelease } from './support/escrow-release';

const MINT = 'Mint111111111111111111111111111111111111111';
const CHANNEL = 'Chan111111111111111111111111111111111111111';
const PAYER = 'Payer11111111111111111111111111111111111111';
const PAY_TO = 'PayTo11111111111111111111111111111111111111';
const TREASURY = 'Treas11111111111111111111111111111111111111';
const PROGRAM_TREASURY = 'Sweep11111111111111111111111111111111111111';
// Any 64 bytes form a well-formed signature.
const SIGNATURE = getBase58Decoder().decode(new Uint8Array(64).fill(7));

// A claim: escrow 1000 → payTo 9, treasury 0, payer 990, one unit of dust to the program treasury.
const claim = await escrowRelease({
  channelId: CHANNEL,
  mint: MINT,
  payouts: [
    { owner: PAY_TO, amount: '9' },
    { owner: TREASURY, amount: '0' },
    { owner: PAYER, amount: '990' },
    { owner: PROGRAM_TREASURY, amount: '1' },
  ],
});
const RELEASED = {
  sellerAtomic: 9n,
  feeAtomic: 0n,
  payerAtomic: 990n,
  payerAccount: false,
};

type Found = Awaited<
  ReturnType<ReturnType<UptoTransactionRpc['getTransaction']>['send']>
>;
type Balances = NonNullable<NonNullable<Found>['meta']>['preTokenBalances'];

function transaction(
  overrides: {
    err?: unknown;
    keys?: string[];
    loaded?: string[];
    before?: Balances;
    after?: Balances;
  } = {},
): NonNullable<Found> {
  return {
    meta: {
      err: overrides.err ?? null,
      preTokenBalances: overrides.before ?? [],
      postTokenBalances: overrides.after ?? [],
      innerInstructions: claim.innerInstructions,
      ...(overrides.loaded && {
        loadedAddresses: { writable: overrides.loaded, readonly: [] },
      }),
    },
    transaction: {
      signatures: [SIGNATURE],
      message: { accountKeys: overrides.keys ?? claim.accountKeys },
    },
  };
}

function read(send: () => Promise<Found>, required = false) {
  return createUptoReceiptReader({
    getTransaction: () => ({ send }),
  }).transfer({
    transaction: SIGNATURE,
    channelId: CHANNEL,
    mint: MINT,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
    payer: PAYER,
    payTo: PAY_TO,
    treasury: TREASURY,
    required,
  });
}

void test('a claim reports each share the escrow paid', async () => {
  assert.deepEqual(await read(async () => transaction()), {
    increased: false,
    released: RELEASED,
  });
});

void test('a missing, failed or foreign transaction shows no release', async () => {
  for (const found of [
    null,
    transaction({ err: { InstructionError: [0, 'Custom'] } }),
    transaction({ keys: claim.accountKeys.filter((key) => key !== CHANNEL) }),
  ])
    assert.deepEqual(await read(async () => found), { increased: false });
});

void test('balances that other transfers moved never stand in for the escrow payments', async () => {
  const balance = (owner: string, amount: string) => ({
    mint: MINT,
    owner,
    uiTokenAmount: { amount },
  });
  const found = transaction({
    before: [balance(CHANNEL, '1000'), balance(PAY_TO, '14')],
    after: [balance(PAY_TO, '5'), balance(PAYER, '5000')],
  });
  assert.deepEqual((await read(async () => found)).released, RELEASED);
});

void test('a required history transaction missing from the RPC is unavailable', async () => {
  await assert.rejects(
    read(async () => null, true),
    (error) =>
      error instanceof UptoError && error.code === UPTO_ERROR_CODES.UNAVAILABLE,
  );
});

void test('an unreachable RPC is unavailable', async () => {
  await assert.rejects(
    read(async () => {
      throw new Error('rpc down at https://rpc.example/?api-key=secret');
    }),
    (error) =>
      error instanceof UptoError &&
      error.code === UPTO_ERROR_CODES.UNAVAILABLE &&
      !error.message.includes('api-key'),
  );
});

void test('a channel reached through an address lookup table still counts as touched', async () => {
  const [, ...loaded] = claim.accountKeys;
  const found = transaction({ keys: [CHANNEL], loaded });
  assert.deepEqual((await read(async () => found)).released, RELEASED);
});

void test('a top-up is reported as an increase and no release', async () => {
  const found = transaction({
    keys: [CHANNEL],
    after: [{ mint: MINT, owner: CHANNEL, uiTokenAmount: { amount: '500' } }],
  });
  assert.deepEqual(await read(async () => found), { increased: true });
});
