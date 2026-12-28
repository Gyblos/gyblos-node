import assert from 'node:assert/strict';
import { test } from 'node:test';

import { UPTO_CHANNEL_ACCOUNT } from 'x402-upto-metered';

import { JOURNAL_PHASE as PHASE } from '@gyblos/gateway/merchant-journal';
import { createBuyerObservationRpc } from '@gyblos/payments-upto';
import { batchSessionObserver } from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { asMap } from './support/gateway';
import { merchantFlow } from './support/gateway-merchant-flow';
import { OFFLINE_RPC_URL } from './support/unsent-opening';

void test('a confirmed seller close recovers the exact approved batch after a lost acknowledgement', async (t) => {
  const f = await merchantFlow(t);
  const input = f.input();
  f.behavior.lostAck = true;
  assert.equal((await f.run(input)).status, 502);
  const closed = await f.service().runtime.seller.close();
  assert.equal(closed.chargedAtomic, '82');
  await f.restart();
  const { buyer, operator, runtime } = f.service();
  const receipt = () =>
    operator.run(
      'receipt',
      { requestId: input.requestId, seller: input.seller },
      new AbortController().signal,
    );
  f.rig.confirmed(false);
  await operator.recover();
  assert.equal(buyer.findRequest(input.requestId)?.phase, PHASE.APPROVED);
  assert.notEqual((await receipt()).status, 200);
  const before = f.paths.length;
  f.rig.confirmed(true);
  await operator.recover();
  assert.equal(buyer.findRequest(input.requestId)?.phase, PHASE.ACKNOWLEDGED);
  assert.equal(runtime.buyer.buyer.snapshot().state, SESSION_STATES.CLOSED);
  assert.equal((await asMap(await receipt())).lineId, input.requestId);
  assert.equal(await runtime.buyer.buyer.recoverApproval(), undefined);
  assert.deepEqual(await operator.closeChannel(), closed);
  assert.equal(f.paths.length, before);
  assert.deepEqual(f.calls, [input.requestId]);
  assert.deepEqual(f.rig.calls, ['deposit', 'refund']);
});

void test('a missing distribution cannot stand in for a seller acknowledgement after restart', async (t) => {
  const f = await merchantFlow(t);
  const input = f.input();
  f.behavior.lostAck = true;
  assert.equal((await f.run(input)).status, 502);
  const closed = await f.service().runtime.seller.close();
  await f.restart();
  const { terms, buyerOptions } = f.rig;
  let slot = 1_000_000_000;
  const rpc = createBuyerObservationRpc(OFFLINE_RPC_URL, async (_, init) => {
    const { id, method } = JSON.parse(String(init.body));
    const results: Record<string, unknown> = {
      getGenesisHash: terms.network.split(':')[1],
      getEpochInfo: { absoluteSlot: slot, blockHeight: 10 },
      getAccountInfo: { context: { slot }, value: null },
      getSignaturesForAddress: [],
    };
    assert.ok(Object.hasOwn(results, method));
    return Response.json({ jsonrpc: '2.0', id, result: results[method] });
  });
  const { settlement } = batchSessionObserver({
    paths: buyerOptions.paths,
    terms,
    rpcUrl: OFFLINE_RPC_URL,
    rpc,
  });
  assert.equal(await settlement(closed.channelId), undefined);
  slot += UPTO_CHANNEL_ACCOUNT.openSlotWindow + 1;
  const estimate = await settlement(closed.channelId);
  assert.equal(estimate?.unproven, true);
  assert.equal(estimate?.chargedAtomic, closed.chargedAtomic);
  const temporary = t.mock.method(f.rig, 'observeAt', async () => estimate);
  const { buyer, operator } = f.service();
  await operator.recover();
  assert.equal(buyer.findRequest(input.requestId)?.phase, PHASE.APPROVED);
  await assert.rejects(operator.closeChannel());
  temporary.mock.restore();
  await f.restart();
  await f.service().operator.recover();
  assert.equal(
    f.service().buyer.findRequest(input.requestId)?.phase,
    PHASE.ACKNOWLEDGED,
  );
  assert.deepEqual(f.calls, [input.requestId]);
  assert.deepEqual(f.rig.calls, ['deposit', 'refund']);
});

void test('an independent close between purchases reconciles the remaining untouched intent without a second close', async (t) => {
  const f = await merchantFlow(t);
  const first = f.input();
  assert.equal((await f.run(first)).status, 200);
  const { operator, runtime, buyer } = f.service();
  const closed = await runtime.seller.close();
  const next = f.input();
  assert.notEqual((await f.run(next)).status, 200);
  assert.deepEqual(f.calls, [first.requestId]);
  assert.equal(buyer.findRequest(next.requestId)?.started.length, 0);
  const before = f.paths.length;
  assert.deepEqual(await operator.closeChannel(), closed);
  assert.equal(buyer.findRequest(next.requestId)?.phase, PHASE.DECLINED);
  assert.equal(runtime.buyer.buyer.snapshot().state, SESSION_STATES.CLOSED);
  assert.equal(f.paths.length, before);
  assert.deepEqual(f.rig.calls, ['deposit', 'refund']);
  await f.restart();
  assert.equal(
    f.service().buyer.findRequest(next.requestId)?.phase,
    PHASE.DECLINED,
  );
});

void test('a different final charge cannot resolve an approved receipt', async (t) => {
  const f = await merchantFlow(t);
  const input = f.input();
  f.behavior.lostAck = true;
  assert.equal((await f.run(input)).status, 502);
  const closed = await f.service().runtime.seller.close();
  await f.restart();
  const { operator, runtime, buyer } = f.service();
  const observe = runtime.buyer.reconcile;
  let reads = 0;
  t.mock.method(runtime.buyer, 'reconcile', async () => {
    reads++;
    await observe();
    return { ...closed, chargedAtomic: '81', refundedAtomic: '999919' };
  });
  await operator.recover();
  assert.equal(reads, 1);
  assert.equal(buyer.findRequest(input.requestId)?.phase, PHASE.APPROVED);
  await assert.rejects(operator.closeChannel());
  assert.deepEqual(f.calls, [input.requestId]);
  assert.deepEqual(f.rig.calls, ['deposit', 'refund']);
});
void test('a final channel amount alone cannot clear a line that might have executed', async (t) => {
  const f = await merchantFlow(t);
  f.behavior.loseAnswer = true;
  const input = f.input();
  assert.equal((await f.run(input)).status, 502);
  await f.restart();
  const { runtime, operator, buyer } = f.service();
  const observe = t.mock.method(runtime.buyer, 'reconcile', async () => ({
    channelId: runtime.buyer.buyer.snapshot().channelId,
    chargedAtomic: '0',
    refundedAtomic: '1000000',
    transaction: 'synthetic-settlement',
  }));
  await operator.recover();
  await assert.rejects(operator.closeChannel());
  assert.equal(observe.mock.callCount(), 0);
  assert.equal(buyer.findRequest(input.requestId)?.phase, PHASE.RESERVED);
  assert.equal(
    (
      await operator.run(
        'receipt',
        { requestId: input.requestId, seller: input.seller },
        new AbortController().signal,
      )
    ).status,
    409,
  );
  assert.deepEqual(f.calls, [input.requestId]);
});
