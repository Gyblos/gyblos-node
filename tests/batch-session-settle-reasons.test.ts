import assert from 'node:assert/strict';
import { test } from 'node:test';

import { batchSdkDiagnosticCode } from '@gyblos/payments-upto/batch-session';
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
