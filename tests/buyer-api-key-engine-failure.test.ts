import assert from 'node:assert/strict';
import test from 'node:test';

import {
  executeApiKey,
  executeApiKeySession,
} from '@gyblos/buyer/api-key-execution';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { HTTP_STATUS } from '@gyblos/config';
import { DeclinedChannelRequest } from '@gyblos/node/batch-buyer';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { declinedKeyCharge } from '@gyblos/payments-upto/batch-session';
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { sessionRig } from './support/batch-session';

const quote = (sellerNodeId: string, requestId = 'synthetic') => ({
  maxAtomic: '100',
  requestId,
  requestDigest: 'a'.repeat(64),
  sellerNodeId,
});

void test('a released engine failure frees the key reservation and keeps the engine error', async () => {
  const sellerNodeId = 'b'.repeat(64);
  const keys = await createBuyerApiKeys({
    files: { read: async () => undefined, write: async () => {} },
    scope: {
      network: 'synthetic',
      mint: '1'.repeat(32),
      payer: '2'.repeat(32),
    },
  });
  try {
    const key = await keys.create('Synthetic', '1000');
    const failure: unknown = await executeApiKey(
      keys,
      key.id,
      new AbortController().signal,
      (_signal, operation) =>
        executeApiKeySession(operation, sellerNodeId, async () => {
          await operation!.reserve(quote(sellerNodeId));
          throw new DeclinedChannelRequest(
            sellerNodeId,
            PAID_EXECUTION_CODES.ENGINE,
          );
        }),
    ).then(
      () => undefined,
      (error: unknown) => error,
    );
    assert.ok(failure instanceof BatchChannelError);
    assert.equal(failure.code, PAID_EXECUTION_CODES.ENGINE);
    const view = classifyPaidError(failure);
    assert.equal(view?.code, PAID_EXECUTION_CODES.ENGINE);
    assert.equal(view?.status, HTTP_STATUS.serviceUnavailable);
    const snapshot = await keys.snapshot();
    assert.equal(snapshot.blocked, false);
    assert.equal(snapshot.keys[0]?.reservedAtomic, '0');
    assert.equal(snapshot.keys[0]?.spentAtomic, '0');
  } finally {
    await keys.close();
  }
});

void test('the automatic review releases an abandoned unbilled request and unblocks the key', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  const request = rig.request(1, '100');
  await rig.buyer.beginBlocks(request);
  const scope = {
    network: rig.terms.network,
    mint: rig.terms.mint,
    payer: rig.terms.buyer,
  };
  let reviews = 0;
  const keys = await createBuyerApiKeys({
    files: { read: async () => undefined, write: async () => {} },
    scope,
    confirmCharge: async (ref, current) => {
      reviews++;
      await rig.buyer.releaseAbandoned?.(async () => true);
      return declinedKeyCharge(
        rig.buyerOptions.paths,
        ref,
        current,
        rig.terms.buyerNodeId,
      );
    },
  });
  try {
    const key = await keys.create('Synthetic', '1000');
    await assert.rejects(
      executeApiKey(
        keys,
        key.id,
        new AbortController().signal,
        async (_signal, operation) => {
          await operation!.reserve({
            ...quote(rig.terms.sellerNodeId, request.requestId),
            requestDigest: 'c'.repeat(64),
          });
          await operation!.bindExecution(
            request.requestId,
            request.requestDigest,
          );
          throw new BatchChannelError(PAID_EXECUTION_CODES.ENGINE);
        },
      ),
      { code: PAID_EXECUTION_CODES.ENGINE },
    );
    await keys.reconcileAbandoned();
    const snapshot = await keys.snapshot();
    assert.equal(snapshot.blocked, false);
    assert.equal(snapshot.keys[0]?.reservedAtomic, '0');
    assert.equal(snapshot.keys[0]?.spentAtomic, '0');
    assert.equal(rig.buyer.snapshot().reservedAtomic, '0');
    assert.ok(reviews >= 1);
  } finally {
    await keys.close();
  }
});
