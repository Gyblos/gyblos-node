import assert from 'node:assert/strict';
import test from 'node:test';

import { getBase58Decoder } from '@solana/kit';

import {
  createUptoReceiptReader,
  UPTO_ERROR_CODES,
  type UptoTransactionRpc,
} from '../src/index';

const MINT = 'Mint111111111111111111111111111111111111111';
const CHANNEL = 'Chan111111111111111111111111111111111111111';
const PAYER = 'Payer11111111111111111111111111111111111111';
const PAY_TO = 'PayTo11111111111111111111111111111111111111';
const TREASURY = 'Treas11111111111111111111111111111111111111';
const SIGNATURE = getBase58Decoder().decode(new Uint8Array(64).fill(7));

const CLAIM = [
  { owner: CHANNEL, before: 1000n, after: 0n },
  { owner: PAY_TO, before: 0n, after: 10n },
  { owner: PAYER, before: 0n, after: 990n },
];

function transaction(
  flows: { owner: string; before: bigint | null; after: bigint }[],
  overrides: { err?: unknown; keys?: string[] } = {},
) {
  const balance = (flow: { owner: string }, index: number, amount: bigint) => ({
    accountIndex: index,
    mint: MINT,
    owner: flow.owner,
    uiTokenAmount: { amount: String(amount) },
  });
  return {
    meta: {
      err: overrides.err ?? null,
      preTokenBalances: flows.flatMap((flow, index) =>
        flow.before === null ? [] : [balance(flow, index + 1, flow.before)],
      ),
      postTokenBalances: flows.map((flow, index) =>
        balance(flow, index + 1, flow.after),
      ),
    },
    transaction: {
      message: { accountKeys: overrides.keys ?? [PAYER, CHANNEL] },
    },
  };
}

type RequiredTransaction = Awaited<
  ReturnType<ReturnType<UptoTransactionRpc['getTransaction']>['send']>
>;

function required(found: RequiredTransaction) {
  return createUptoReceiptReader({
    getTransaction: () => ({ send: async () => found }),
  }).transfer({
    transaction: SIGNATURE,
    channelId: CHANNEL,
    mint: MINT,
    maxAtomic: '1000',
    payer: PAYER,
    payTo: PAY_TO,
    treasury: TREASURY,
    required: true,
  });
}

for (const side of ['preTokenBalances', 'postTokenBalances'] as const) {
  for (const missing of [null, undefined]) {
    void test(`a required channel receipt rejects ${side} when ${missing}`, async () => {
      const found = transaction(CLAIM);
      await assert.rejects(
        required({ ...found, meta: { ...found.meta, [side]: missing } }),
        { code: UPTO_ERROR_CODES.UNAVAILABLE },
      );
    });
  }
}

void test('required receipts distinguish empty lists and absent accounts from missing metadata', async () => {
  const none = { settled: undefined, deposited: false, increased: false };
  assert.deepEqual(await required(transaction([])), none);
  const opening = transaction([{ owner: CHANNEL, before: null, after: 1000n }]);
  assert.equal((await required(opening)).deposited, true);
  const close = transaction(CLAIM);
  close.meta.postTokenBalances = close.meta.postTokenBalances.filter(
    (row) => row.owner !== CHANNEL,
  );
  assert.equal((await required(close)).settled?.chargedAtomic, '10');
  for (const overrides of [{ keys: [PAYER] }, { err: 'failed' }]) {
    const found = transaction([], overrides);
    assert.deepEqual(
      await required({ ...found, meta: { err: found.meta.err } }),
      none,
    );
  }
});

for (const field of ['owner', 'mint']) {
  for (const side of ['preTokenBalances', 'postTokenBalances'] as const) {
    void test(`a required channel transaction rejects missing ${field} in ${side}`, async () => {
      const found = transaction([{ owner: CHANNEL, before: 0n, after: 25n }]);
      Reflect.deleteProperty(found.meta[side][0]!, field);
      await assert.rejects(required(found), {
        code: UPTO_ERROR_CODES.UNAVAILABLE,
      });
    });
  }
}
