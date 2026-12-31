import assert from 'node:assert/strict';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { openReceiptStore } from '@gyblos/node/receipts';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { paidPair } from '../support/receipt-upload';
import {
  checkRecoveredReceipts,
  remainingBudget,
} from './multiplychain-recovery';

void test('the local benchmark caps all seven approvals together before dispatch', () => {
  assert.equal(remainingBudget(0n), '20000');
  assert.equal(remainingBudget(82n), '19918');
  assert.equal(remainingBudget(19999n), '1');
  for (const amount of [-1n, 20000n, 20001n]) {
    assert.throws(() => remainingBudget(amount));
  }
});

void test('the benchmark reopens its receipt queue and reconciles exactly one pair per charged request', async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), 'bench-receipts-'));
  const { buyer, receipt } = await paidPair();
  const settings = {
    environment: { GYBLOS_HOME: dir.path },
    role: P2P_ROLES.BUYER,
    nodeId: buyer.nodeId,
  };
  const { requestId, channel } = receipt.seller.record;
  const sample = { requestId, input: 2, output: 8, approved: 70n };
  const verify = (entry = sample, id = channel.channelId) =>
    checkRecoveredReceipts(settings, id, [entry]);
  await assert.rejects(verify());
  await openReceiptStore(settings).put(receipt);
  await openReceiptStore(settings).put(receipt);
  assert.equal(await verify(), 1);
  await assert.rejects(verify(sample, 'another'));
  for (const change of [
    { requestId: 'another' },
    { input: 3 },
    { output: 9 },
    { approved: 69n },
  ])
    await assert.rejects(verify({ ...sample, ...change }));
  await assert.rejects(
    checkRecoveredReceipts(settings, channel.channelId, [sample, sample]),
  );
});
