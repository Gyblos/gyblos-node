import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createUptoReceiptReader,
  UPTO_ERROR_CODES,
  UPTO_TOKEN_INSTRUCTIONS,
} from '../src/index';
import {
  amount,
  CHANNEL,
  CLAIM,
  claimed,
  close,
  ESCROW,
  KEYS,
  MINT,
  OTHER_ESCROW,
  PAID,
  pay,
  PAYER,
  receiptQuery,
  RELEASED,
  required,
  TO_PAYER,
  TO_SELLER,
  TO_TREASURY,
  token,
  transaction,
} from './escrow-fixture';

const BALANCE = { mint: MINT, uiTokenAmount: { amount: '0' } };
const { BATCH, CLOSE_ACCOUNT, SET_AUTHORITY, TRANSFER, TRANSFER_CHECKED } =
  UPTO_TOKEN_INSTRUCTIONS;

void test('a release reports what the escrow itself paid once the program closes it', async () => {
  for (const inner of [
    [...PAID, close()],
    [pay(TO_SELLER, 500n, OTHER_ESCROW), ...PAID, close(OTHER_ESCROW), close()],
    [
      token([ESCROW, KEYS[TO_SELLER]!, CHANNEL], [TRANSFER, ...amount(9n)]),
      ...PAID.slice(1),
      close(),
    ],
    [
      token(
        [
          ...[TO_SELLER, TO_TREASURY, TO_PAYER].flatMap((to) => [
            ESCROW,
            MINT,
            KEYS[to]!,
            CHANNEL,
          ]),
          ...[ESCROW, PAYER, CHANNEL],
        ],
        [
          BATCH,
          ...[9n, 1n, 990n].flatMap((value) => [
            4,
            10,
            TRANSFER_CHECKED,
            ...amount(value),
            6,
          ]),
          ...[3, 1, CLOSE_ACCOUNT],
        ],
      ),
    ],
  ])
    assert.deepEqual(
      (await required(transaction([], { keys: KEYS, inner }))).released,
      RELEASED,
    );
});

const direct = (instructions: ReturnType<typeof token>[]) => {
  const found = claimed();
  const { message, signatures } = found.transaction;
  return {
    ...found,
    transaction: { signatures, message: { ...message, instructions } },
  };
};

void test('a payer whose token account is closed or handed over in the transaction did not hold it throughout', async () => {
  const held = [{ ...BALANCE, accountIndex: TO_PAYER, owner: PAYER }];
  const own = KEYS[TO_PAYER]!;
  const seller = KEYS[TO_SELLER]!;
  const shut = (key: string) => token([key, PAYER, PAYER], [CLOSE_ACCOUNT]);
  const closed = shut(own);
  const handed = token([own, PAYER], [SET_AUTHORITY, 2, 0]);
  const batched = token([own, PAYER, PAYER], [BATCH, 3, 1, CLOSE_ACCOUNT]);
  for (const { outer, inner, payerAccount } of [
    { outer: [], payerAccount: true },
    { outer: [shut(seller)], payerAccount: true },
    { outer: [token([own], [CLOSE_ACCOUNT], CHANNEL)], payerAccount: true },
    { outer: [closed], payerAccount: false },
    { outer: [handed], payerAccount: false },
    { outer: [batched], payerAccount: false },
    { outer: [], inner: [closed], payerAccount: false },
    { outer: undefined, payerAccount: false },
  ]) {
    const found = outer ? direct(outer) : claimed();
    const { released } = await required({
      ...found,
      meta: {
        ...found.meta,
        preTokenBalances: held,
        postTokenBalances: held,
        innerInstructions: [
          { instructions: [...PAID, ...(inner ?? []), close()] },
        ],
      },
    });
    assert.deepEqual(released, { ...RELEASED, payerAccount });
  }
});

void test('a release reports whether the payer held its token account throughout', async () => {
  const held = { ...BALANCE, accountIndex: TO_PAYER, owner: PAYER };
  for (const [before, after, payerAccount] of [
    [[held], [held], true],
    [[held], [], false],
    [[], [held], false],
    [[{ ...held, accountIndex: TO_SELLER }], [held], false],
    [[{ ...held, owner: CHANNEL }], [held], false],
  ] as const) {
    const found = direct([]);
    const { released } = await required({
      ...found,
      meta: {
        ...found.meta,
        preTokenBalances: [...before],
        postTokenBalances: [...after],
      },
    });
    assert.deepEqual(released, { ...RELEASED, payerAccount });
  }
});

void test('a payout that leaves the escrow open, or closes another account, is no release', async () => {
  for (const inner of [
    PAID,
    [...PAID, close(OTHER_ESCROW)],
    [...PAID, token([ESCROW, PAYER, CHANNEL], [CLOSE_ACCOUNT], CHANNEL)],
  ])
    assert.equal(
      (await required(transaction(CLAIM, { keys: KEYS, inner }))).released,
      undefined,
    );
});

void test('a transaction on the escrow without readable program instructions is unavailable', async () => {
  const found = claimed();
  for (const innerInstructions of [
    null,
    undefined,
    [{ index: 0, instructions: null }],
    [{ index: 0, instructions: [{ ...close(), data: '0' }] }],
    [
      {
        index: 0,
        instructions: [
          token([ESCROW, MINT, PAYER, CHANNEL], [TRANSFER_CHECKED, 1]),
          close(),
        ],
      },
    ],
    [
      {
        index: 0,
        instructions: [token([ESCROW], [BATCH, 4, 10, TRANSFER_CHECKED])],
      },
    ],
  ]) {
    Reflect.set(found.meta, 'innerInstructions', innerInstructions);
    await assert.rejects(required(found, true), {
      code: UPTO_ERROR_CODES.UNAVAILABLE,
    });
  }
});

void test('a release names what it paid without the payer only when the chain lists no token account of the payer afterwards', async () => {
  const inner = [pay(TO_SELLER, 10n), pay(TO_TREASURY, 990n), close()];
  const found = transaction([], { keys: KEYS, inner });
  const after = async (postTokenBalances: unknown) => {
    const read = { ...found, meta: { ...found.meta, postTokenBalances } };
    const { released } = await createUptoReceiptReader({
      getTransaction: () => ({ send: async () => read as never }),
    }).transfer(receiptQuery());
    return released?.absentPayerAtomic;
  };
  assert.equal(await after([]), 1000n);
  assert.equal(await after([{ ...BALANCE, accountIndex: TO_SELLER }]), 1000n);
  assert.equal(
    await after([{ ...BALANCE, accountIndex: TO_PAYER }]),
    undefined,
  );
  assert.equal(await after([BALANCE]), undefined);
  assert.equal(await after(null), undefined);
});
