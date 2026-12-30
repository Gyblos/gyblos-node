import assert from 'node:assert/strict';
import test from 'node:test';

import { getBase58Decoder } from '@solana/kit';

import { createUptoReceiptReader, UPTO_ERROR_CODES } from '../src/index';
import {
  CHANNEL,
  CLAIM,
  claimed,
  PAY_TO,
  PAYER,
  receiptQuery,
  RELEASED,
  required,
  SIGNATURE,
  transaction,
  TREASURY,
} from './escrow-fixture';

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
  const none = { increased: false };
  assert.deepEqual(await required(transaction([])), none);
  const opening = transaction([{ owner: CHANNEL, before: null, after: 1000n }]);
  assert.equal((await required(opening)).increased, true);
  assert.deepEqual((await required(claimed())).released, RELEASED);
  for (const overrides of [
    { keys: [PAYER] },
    { err: 'BlockhashNotFound' },
    { err: { InstructionError: [0, { Custom: 1 }] } },
  ]) {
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

for (const err of [
  undefined,
  false,
  0,
  '',
  'unknown',
  [],
  {},
  { InstructionError: [0, 'Custom'] },
  { InsufficientFundsForRent: {} },
]) {
  void test(`required receipt refuses an increase with ambiguous err ${JSON.stringify(err)}`, async () => {
    const found = transaction([{ owner: CHANNEL, before: 0n, after: 25n }], {
      err,
    });
    if (err === undefined) Reflect.deleteProperty(found.meta, 'err');
    await assert.rejects(required(found), {
      code: UPTO_ERROR_CODES.UNAVAILABLE,
    });
  });
}
for (const field of ['owner', 'mint'] as const) {
  for (const invalid of ['whitespace', 'invalid address']) {
    void test(`required receipt refuses ${invalid} in ${field} on an increase`, async () => {
      const found = transaction([{ owner: CHANNEL, before: 0n, after: 25n }]);
      const after = found.meta.postTokenBalances[0]!;
      after[field] =
        invalid === 'whitespace' ? ' ' + after[field] : '0'.repeat(32);
      await assert.rejects(required(found), {
        code: UPTO_ERROR_CODES.UNAVAILABLE,
      });
    });
  }
}
void test('required receipt rejects a contradictory legacy status', async () => {
  const found = transaction([{ owner: CHANNEL, before: 0n, after: 25n }]);
  Reflect.set(found.meta, 'status', { Err: 'BlockhashNotFound' });
  await assert.rejects(required(found), { code: UPTO_ERROR_CODES.UNAVAILABLE });
});

void test('required receipts reject noncanonical amounts instead of coercing to zero', async () => {
  const found = transaction([{ owner: CHANNEL, before: 0n, after: 25n }]);
  found.meta.postTokenBalances[0]!.uiTokenAmount.amount = ' ';
  await assert.rejects(required(found), { code: UPTO_ERROR_CODES.UNAVAILABLE });
});

void test('explicit failures agree with legacy status but cannot match successful history', async () => {
  for (const err of [
    'BlockhashNotFound',
    { InstructionError: [0, 'InvalidArgument'] },
    { InstructionError: [0n, { Custom: 1n }] },
    { InsufficientFundsForRent: { account_index: 0n } },
    { DuplicateInstruction: 0 },
    { ProgramExecutionTemporarilyRestricted: { account_index: 1 } },
  ]) {
    const found = transaction([{ owner: CHANNEL, before: 0n, after: 25n }], {
      err,
    });
    Reflect.set(found.meta, 'status', { Err: err });
    assert.equal((await required(found)).increased, false);
    await assert.rejects(required(found, true), {
      code: UPTO_ERROR_CODES.UNAVAILABLE,
    });
  }
  const success = transaction([{ owner: CHANNEL, before: 0n, after: 25n }]);
  Reflect.set(success.meta, 'status', { Ok: null });
  assert.equal((await required(success, true)).increased, true);
});

void test('a successful channel history receipt cannot omit the channel key', async () => {
  const found = transaction([{ owner: CHANNEL, before: 0n, after: 25n }], {
    keys: [PAYER],
  });
  assert.equal((await required(found)).increased, false);
  await assert.rejects(required(found, true), {
    code: UPTO_ERROR_CODES.UNAVAILABLE,
  });
});
for (const side of ['writable', 'readonly']) {
  void test(`a channel key in loaded ${side} addresses binds a history receipt`, async () => {
    const found = transaction([{ owner: CHANNEL, before: 0n, after: 25n }], {
      keys: [PAYER],
    });
    const loadedAddresses = { writable: [], readonly: [], [side]: [CHANNEL] };
    assert.equal(
      (
        await required(
          { ...found, meta: { ...found.meta, loadedAddresses } },
          true,
        )
      ).increased,
      true,
    );
  });
}

void test('a nested array cannot impersonate a channel key by string coercion', async () => {
  const found = transaction([{ owner: CHANNEL, before: 0n, after: 25n }]);
  Reflect.set(found.transaction.message.accountKeys, 1, [CHANNEL]);
  await assert.rejects(required(found, true), {
    code: UPTO_ERROR_CODES.UNAVAILABLE,
  });
});

void test('history with no message keys is unavailable without exposing a parser error', async () => {
  const found = transaction([{ owner: CHANNEL, before: 0n, after: 25n }]);
  Reflect.deleteProperty(found.transaction.message, 'accountKeys');
  await assert.rejects(required(found, true), {
    code: UPTO_ERROR_CODES.UNAVAILABLE,
  });
});

const OTHER = getBase58Decoder().decode(new Uint8Array(64).fill(8));
for (const [variant, signatures] of [
  ['missing', undefined],
  ['empty', []],
  ['not an array', SIGNATURE],
  ['malformed', ['invalid']],
  ['mismatched', [OTHER]],
  ['secondary', [OTHER, SIGNATURE]],
  ['coerced', [[SIGNATURE]]],
] as const) {
  void test(`required history rejects ${variant} transaction signature`, async () => {
    const found = transaction(CLAIM);
    if (signatures === undefined)
      Reflect.deleteProperty(found.transaction, 'signatures');
    else Reflect.set(found.transaction, 'signatures', signatures);
    for (const expected of [true, false])
      await assert.rejects(required(found, expected), {
        code: UPTO_ERROR_CODES.UNAVAILABLE,
      });
  });
}
void test('history accepts the requested first signature with additional signers', async () => {
  const found = claimed();
  found.transaction.signatures.push(OTHER);
  assert.deepEqual((await required(found, true)).released, RELEASED);
});

for (const variant of ['absent', 'mismatched']) {
  const receipt = () => {
    if (variant === 'absent') return null;
    const found = transaction(CLAIM);
    found.transaction.signatures[0] = OTHER;
    return found;
  };

  for (const flag of ['required', 'expectedSuccess']) {
    void test(`inherited ${flag} rejects a receipt that is ${variant}`, async () => {
      let reads = 0;
      let enabled = true;
      const query = receiptQuery();
      Object.setPrototypeOf(query, {
        get [flag]() {
          reads++;
          return enabled;
        },
      });
      const reader = createUptoReceiptReader({
        getTransaction: () => ({
          send: async () => {
            enabled = false;
            query.transaction = OTHER;
            return receipt();
          },
        }),
      });
      await assert.rejects(reader.transfer(query), {
        code: UPTO_ERROR_CODES.UNAVAILABLE,
      });
      assert.equal(reads, 1);
    });
  }

  void test(`an optional receipt that is ${variant} shows no transfer`, async () => {
    const reader = createUptoReceiptReader({
      getTransaction: () => ({ send: async () => receipt() }),
    });
    assert.deepEqual(await reader.transfer(receiptQuery()), {
      increased: false,
    });
  });
}

void test('a pending receipt keeps the original query values', async () => {
  const query = receiptQuery();
  const reader = createUptoReceiptReader({
    getTransaction: () => ({
      send: async () => {
        for (const key of Object.keys(query)) Reflect.set(query, key, OTHER);
        return claimed();
      },
    }),
  });
  assert.deepEqual((await reader.transfer(query)).released, RELEASED);
});

void test('a partial payout never proves final escrow release from balance movements', async () => {
  for (const amount of [95n, 96n, 97n]) {
    const movement = await required(
      transaction([
        { owner: CHANNEL, before: 1000n, after: 900n },
        { owner: PAY_TO, before: 0n, after: amount },
        { owner: TREASURY, before: 0n, after: 4n },
      ]),
    );
    assert.equal(movement.released, undefined);
    assert.equal(movement.increased, false);
  }
});
