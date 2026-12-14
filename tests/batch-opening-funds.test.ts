import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  openingFundsRequirement,
  requireOpeningFunds,
  type OpeningFundsReader,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

const FEE_PAYER = 'fee-payer-under-test';
const CHANNEL_RENT = 100n;
const TOKEN_RENT = 200n;
const FEE_BUDGET = 12_000n;

function reader(balance: bigint, asked: number[] = []): OpeningFundsReader {
  return {
    balance: async () => balance,
    rentExemption: async (bytes) => {
      asked.push(bytes);
      return bytes === 256 ? CHANNEL_RENT : TOKEN_RENT;
    },
  };
}

void test('the opening requirement is the rent of the channel and its token account plus the fee budget', async () => {
  const asked: number[] = [];
  assert.equal(
    await openingFundsRequirement(reader(0n, asked)),
    CHANNEL_RENT + TOKEN_RENT + FEE_BUDGET,
  );
  assert.deepEqual(asked.sort(), [165, 256]);
});

void test('a fee payer short of the opening requirement refuses it with its own code', async () => {
  await assert.rejects(
    requireOpeningFunds(
      reader(CHANNEL_RENT + TOKEN_RENT + FEE_BUDGET - 1n),
      FEE_PAYER,
    ),
    { code: SESSION_CODES.FEE_PAYER_RENT },
  );
  await requireOpeningFunds(
    reader(CHANNEL_RENT + TOKEN_RENT + FEE_BUDGET),
    FEE_PAYER,
  );
});

void test('a fee payer balance the RPC cannot read refuses with an unavailable code, never a guess', async () => {
  const unreadable: OpeningFundsReader = {
    balance: async () => {
      throw new Error('rpc down');
    },
    rentExemption: async () => 1n,
  };
  await assert.rejects(requireOpeningFunds(unreadable, FEE_PAYER), {
    code: SESSION_CODES.UNAVAILABLE,
  });
});

void test('a seller whose fee payer cannot pay the channel rent refuses the opening before any deposit settles', async (t) => {
  const rig = await sessionRig({
    openingFunds: () => requireOpeningFunds(reader(1_000n), FEE_PAYER),
  });
  t.after(rig.dispose);
  await assert.rejects(rig.open(), { code: SESSION_CODES.FEE_PAYER_RENT });
  assert.deepEqual(rig.calls, []);
});

void test('a seller whose fee payer covers the opening settles it as before', async (t) => {
  const rig = await sessionRig({
    openingFunds: () =>
      requireOpeningFunds(
        reader(CHANNEL_RENT + TOKEN_RENT + FEE_BUDGET),
        FEE_PAYER,
      ),
  });
  t.after(rig.dispose);
  await rig.open();
  assert.deepEqual(rig.calls, ['deposit']);
});
