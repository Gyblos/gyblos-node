import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';

import {
  BATCH_SETTLE_CHAIN_ERRORS,
  batchSdkDiagnosticCode,
  batchSdkSettleDetail,
} from '@gyblos/payments-upto/batch-session';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

void test('a failed, pending or duplicate settlement keeps its settle reason and never its message', async (t) => {
  for (const reason of [
    'transaction_failed',
    'settlement_pending',
    'duplicate_settlement',
  ]) {
    const rig = await sessionRig();
    t.after(rig.dispose);
    await rig.open();
    const factory = rig.sellerOptions.facilitator;
    t.mock.method(
      rig.sellerOptions,
      'facilitator',
      async (...args: Parameters<typeof factory>) => ({
        ...(await factory(...args)),
        settle: async () => ({
          success: false,
          network: rig.terms.network,
          transaction: '',
          errorReason: reason,
          errorMessage: 'rpc https://rpc.example/?key=PRIVATE_SENTINEL',
        }),
      }),
    );
    await rig.restart();
    await assert.rejects(rig.seller().close(), (error: unknown) => {
      assert.ok(error instanceof PaymentSessionError);
      assert.equal(error.code, SESSION_CODES.UNAVAILABLE);
      assert.deepEqual(error.cause, new Error(reason));
      assert.equal(batchSdkDiagnosticCode(error), reason);
      return true;
    });
    t.mock.restoreAll();
  }
});

const SENTINEL = 'PRIVATE_SENTINEL_9f3a';
const settleMessages = [
  [
    `transaction ${SENTINEL} failed: {"InstructionError":[2,{"Custom":6001}]}`,
    {
      chainError: BATCH_SETTLE_CHAIN_ERRORS.INSTRUCTION_ERROR,
      instructionIndex: 2,
      programError: 6001,
    },
  ],
  [
    `SolanaError: Error processing Instruction 1: custom program error: 0x1771 at ${SENTINEL}`,
    {
      chainError: BATCH_SETTLE_CHAIN_ERRORS.INSTRUCTION_ERROR,
      instructionIndex: 1,
      programError: 6001,
    },
  ],
  [
    `{"InstructionError":[0,"InvalidAccountData"]} ${SENTINEL}`,
    {
      chainError: BATCH_SETTLE_CHAIN_ERRORS.INSTRUCTION_ERROR,
      instructionIndex: 0,
    },
  ],
  [
    `Transaction simulation failed: InsufficientFundsForFee ${SENTINEL}`,
    { chainError: BATCH_SETTLE_CHAIN_ERRORS.INSUFFICIENT_FUNDS_FOR_FEE },
  ],
  [
    `Blockhash not found ${SENTINEL}`,
    { chainError: BATCH_SETTLE_CHAIN_ERRORS.BLOCKHASH_NOT_FOUND },
  ],
  [
    `transaction ${SENTINEL} expired before confirmation: its blockhash is no longer valid and the network has no record of it`,
    { chainError: BATCH_SETTLE_CHAIN_ERRORS.BLOCKHASH_EXPIRED },
  ],
  [
    `AccountNotFound ${SENTINEL}`,
    { chainError: BATCH_SETTLE_CHAIN_ERRORS.ACCOUNT_NOT_FOUND },
  ],
  [
    `insufficient funds ${SENTINEL}`,
    { chainError: BATCH_SETTLE_CHAIN_ERRORS.INSUFFICIENT_FUNDS },
  ],
  [
    `{"InstructionError":[999,{"Custom":99999999999}]} ${SENTINEL}`,
    { chainError: BATCH_SETTLE_CHAIN_ERRORS.INSTRUCTION_ERROR },
  ],
  [
    `rpc https://rpc.example/?key=${SENTINEL}`,
    { chainError: BATCH_SETTLE_CHAIN_ERRORS.OTHER },
  ],
  [
    `${'x'.repeat(10_000)} InsufficientFundsForFee ${SENTINEL}`,
    { chainError: BATCH_SETTLE_CHAIN_ERRORS.OTHER },
  ],
] as const;

void test('a failed settlement message becomes a closed chain error kind and bounded numbers, never its text', async (t) => {
  for (const [errorMessage, expected] of settleMessages) {
    const rig = await sessionRig();
    t.after(rig.dispose);
    await rig.open();
    const factory = rig.sellerOptions.facilitator;
    t.mock.method(
      rig.sellerOptions,
      'facilitator',
      async (...args: Parameters<typeof factory>) => ({
        ...(await factory(...args)),
        settle: async () => ({
          success: false,
          network: rig.terms.network,
          transaction: '',
          errorReason: 'transaction_failed',
          errorMessage,
        }),
      }),
    );
    await rig.restart();
    await assert.rejects(rig.seller().close(), (error: unknown) => {
      assert.equal(batchSdkDiagnosticCode(error), 'transaction_failed');
      assert.deepEqual(batchSdkSettleDetail(error), expected);
      assert.doesNotMatch(
        inspect(error, { depth: 8, showHidden: true }),
        new RegExp(SENTINEL),
      );
      return true;
    });
    t.mock.restoreAll();
  }
});

void test('a settlement failure without a message or a known reason has no chain detail', async (t) => {
  for (const response of [
    { errorReason: 'transaction_failed' },
    { errorReason: 'unknown_reason', errorMessage: 'InsufficientFundsForFee' },
  ]) {
    const rig = await sessionRig();
    t.after(rig.dispose);
    await rig.open();
    const factory = rig.sellerOptions.facilitator;
    t.mock.method(
      rig.sellerOptions,
      'facilitator',
      async (...args: Parameters<typeof factory>) => ({
        ...(await factory(...args)),
        settle: async () => ({
          success: false,
          network: rig.terms.network,
          transaction: '',
          ...response,
        }),
      }),
    );
    await rig.restart();
    await assert.rejects(rig.seller().close(), (error: unknown) => {
      assert.equal(batchSdkSettleDetail(error), undefined);
      return true;
    });
    t.mock.restoreAll();
  }
});
