import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DeclinedChannelRequest } from '@gyblos/node/batch-buyer';
import { SELLER_UNBILLED_RELEASE_FAILED } from '@gyblos/node/constants';
import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import type { BatchSellerRegistry } from '@gyblos/payments-upto/batch-session';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  BatchChannelError,
  batchSessionRequest,
  buildBatchExecutionRequest,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import {
  ENGINE_DONE_REASONS,
  ENGINE_ERROR_CODES,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';
import { EngineError } from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import {
  blockProduct,
  configureBlockEngine,
} from './support/batch-block-product';
import { batchOfferFixture } from './support/batch-iroh-offer';
import { sessionRig } from './support/batch-session';

for (const blocks of [true, false])
  void test(`an engine failure before any output releases the request on both sides (blocks: ${blocks})`, async (t) => {
    const f = await blockProduct({ blocks });
    t.after(f.close);
    f.offers.generate(async () => {
      throw new Error('Synthetic engine failure');
    });
    const failure: unknown = await f.buyer
      .execute(await f.offers.quote(1), f.offers.input)
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    assert.ok(failure instanceof DeclinedChannelRequest);
    assert.equal(failure.code, PAID_EXECUTION_CODES.ENGINE);
    assert.equal(failure.nodeId, f.f.terms.sellerNodeId);
    await f.buyer.settled();
    await f.wire.settled();
    assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
    assert.equal(f.f.seller().snapshot().reservedAtomic, '0');
    assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '0');
    configureBlockEngine(f.offers);
    await f.buyer.execute(await f.offers.quote(2), f.offers.input);
    assert.notEqual(f.f.buyer.snapshot().cumulativeAtomic, '0');
    assert.equal(
      f.f.buyer.snapshot().channelId,
      f.f.seller().snapshot().channelId,
    );
  });

for (const [seller, olderSeller, lost, outcome] of [
  [
    'an earlier seller',
    true,
    0,
    'gets its channel closed with the whole deposit back',
  ],
  ['an updated seller', false, 0, 'keeps its channel for the next question'],
  ['an updated seller that misses one notice', false, 1, 'keeps it too'],
] as const)
  void test(`${seller} that kept the failed request ${outcome} when reconciling`, async (t) => {
    const f = await blockProduct({ olderSeller });
    t.after(f.close);
    const seller = f.f.seller();
    seller.releaseUnbilled = async () => {
      throw new Error('Synthetic older seller');
    };
    const failures: unknown[] = [];
    const exchange = f.service.exchange;
    f.service.exchange = (...args) =>
      exchange(...args).catch((error: unknown) => {
        failures.push(error);
        throw error;
      });
    f.offers.generate(async () => {
      throw new Error('Synthetic engine failure');
    });
    await assert.rejects(
      f.buyer.execute(await f.offers.quote(1), f.offers.input),
      (error: unknown) =>
        error instanceof BatchChannelError &&
        !(error instanceof DeclinedChannelRequest) &&
        error.code === PAID_EXECUTION_CODES.ENGINE,
    );
    await f.buyer.settled();
    await f.wire.settled();
    assert.equal(failures.length, 1);
    assert.equal(
      Object.getOwnPropertyDescriptor(
        failures[0],
        SELLER_UNBILLED_RELEASE_FAILED,
      )?.value,
      true,
    );
    const stop = f.service.stop;
    let notices = 0;
    if (stop)
      f.service.stop = (...args) => {
        if (notices++ < lost) throw new Error('Synthetic lost notice');
        return stop(...args);
      };
    const request = f.f.buyer.pendingBlockRequest();
    assert.ok(request);
    assert.equal(f.f.buyer.snapshot().reservedAtomic, request.maxAtomic);
    if (olderSeller) {
      const closed = await f.buyer.reconcile();
      assert.equal(closed?.chargedAtomic, '0');
      assert.equal(closed.refundedAtomic, f.f.terms.depositAtomic);
      assert.deepEqual(f.f.calls, ['deposit', 'refund']);
      assert.equal(f.f.buyer.snapshot().state, SESSION_STATES.CLOSED);
      assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '0');
      assert.equal(f.f.seller().snapshot().cumulativeAtomic, '0');
      return;
    }
    assert.equal(await f.buyer.reconcile(), undefined);
    assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
    assert.equal(f.f.buyer.pendingBlockRequest(), undefined);
    assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '0');
    configureBlockEngine(f.offers);
    await f.buyer.execute(await f.offers.quote(2), f.offers.input);
    const { cumulativeAtomic } = f.f.buyer.snapshot();
    assert.notEqual(cumulativeAtomic, '0');
    assert.equal(f.f.seller().snapshot().cumulativeAtomic, cumulativeAtomic);
    assert.equal(f.f.seller().snapshot().reservedAtomic, '0');
    assert.deepEqual(f.f.calls, ['deposit']);
  });

void test('request reuse cannot approve away output published before an invalid engine answer', async (t) => {
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  const registry: BatchSellerRegistry = {
    list: async () => [],
    permits: async () => true,
    backend: () => ({
      inspect: async () => ({
        terms: rig.terms,
        snapshot: rig.seller().snapshot(),
        pending: false,
        recoverable: false,
        lastActivity: 0,
      }),
      create: async () => rig.seller(),
    }),
    async dispose() {},
  };
  const host = await startSellerSessionHost({
    registry,
    description: rig.terms,
    owner: rig.terms.owner,
    nodeId: rig.terms.sellerNodeId,
    now: rig.now,
    offers: () => [offers.live],
  });
  t.after(host.close);
  await rig.open();
  let failures = 0;
  offers.generate(async (input) => {
    if (failures < 8) {
      failures++;
      await input.onText?.('x');
      throw new EngineError(ENGINE_ERROR_CODES.INVALID_RESPONSE);
    }
    return {
      text: 'ok',
      finishReason: ENGINE_DONE_REASONS.STOP,
      usage: {
        inputTokens: 2,
        outputTokens: 2,
        totalDurationNs: 0,
        loadDurationNs: 0,
        inputDurationNs: 0,
        outputDurationNs: 0,
      },
    };
  });
  const input = {
    messages: [{ role: FREE_CHAT_ROLES.USER, content: 'x'.repeat(70 * 1024) }],
    maxTokens: 10,
  };
  const executions = [];
  for (let index = 1; index <= 8; index++) {
    const quote = await offers.quote(index);
    const execution = buildBatchExecutionRequest(
      rig.seller().snapshot().channelId,
      quote,
      input,
    );
    executions.push(execution);
    await rig.buyer.begin(await batchSessionRequest(execution));
    await assert.rejects(
      host.service.exchange(
        parseBatchChannelRequest({
          version: BATCH_CHANNEL.version,
          requestId: execution.requestId,
          method: BATCH_METHODS.EXECUTE,
          params: execution,
        }),
        rig.terms.buyerNodeId,
        new AbortController().signal,
        async () => {},
      ),
      { code: PAID_EXECUTION_CODES.ENGINE },
    );
    assert.equal(await rig.buyer.releaseAbandoned?.(async () => true), true);
  }
  const prepare = async (index: number) =>
    parseBatchChannelRequest({
      version: BATCH_CHANNEL.version,
      requestId: index.toString(16).padStart(32, '0'),
      method: BATCH_METHODS.PREPARE,
      params: {
        terms: rig.terms,
        quote: await offers.quote(index),
        agentLimits: true,
      },
    });
  await assert.rejects(
    host.service.exchange(
      await prepare(90),
      rig.terms.buyerNodeId,
      new AbortController().signal,
    ),
    { code: PAID_EXECUTION_CODES.BUDGET_EXHAUSTED },
  );
  for (const [index, previous] of executions.entries()) {
    const execution = buildBatchExecutionRequest(
      previous.channelId,
      previous.quote,
      {
        messages: [{ role: FREE_CHAT_ROLES.USER, content: `cheap ${index}` }],
        maxTokens: 10,
      },
    );
    await rig.buyer.begin(await batchSessionRequest(execution));
    await assert.rejects(
      host.service.exchange(
        parseBatchChannelRequest({
          version: BATCH_CHANNEL.version,
          requestId: execution.requestId,
          method: BATCH_METHODS.EXECUTE,
          params: execution,
        }),
        rig.terms.buyerNodeId,
        new AbortController().signal,
        async () => {},
      ),
      { code: PAID_EXECUTION_CODES.BUDGET_EXHAUSTED },
    );
    assert.equal(await rig.buyer.releaseAbandoned?.(async () => true), true);
  }
  assert.equal(offers.generations(), 8);
  await assert.rejects(
    host.service.exchange(
      await prepare(91),
      rig.terms.buyerNodeId,
      new AbortController().signal,
    ),
    { code: PAID_EXECUTION_CODES.BUDGET_EXHAUSTED },
  );
});

void test('a released unbilled request stays single-use after seller restart', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  const request = rig.request(1);
  await rig.buyer.begin(request);
  await rig.seller().reserve(request, rig.terms.buyerNodeId);
  await rig.seller().finish(request.requestId, '0');
  assert.equal(await rig.seller().releaseUnbilled?.(request.requestId), true);
  await assert.rejects(rig.seller().reserve(request, rig.terms.buyerNodeId), {
    code: SESSION_CODES.BINDING,
  });
  await rig.restart();
  await assert.rejects(rig.seller().reserve(request, rig.terms.buyerNodeId), {
    code: SESSION_CODES.BINDING,
  });
  await rig.seller().reserve(rig.request(2), rig.terms.buyerNodeId);
});

void test('an engine failure after a certified block is never released as unbilled', async (t) => {
  const f = await blockProduct();
  t.after(f.close);
  f.offers.generate(async (input) => {
    await input.onText?.('aa ');
    throw new Error('Synthetic engine interruption');
  });
  await assert.rejects(
    f.buyer.execute(await f.offers.quote(1), f.offers.input),
    (error: unknown) => !(error instanceof DeclinedChannelRequest),
  );
  await f.buyer.settled();
  await f.wire.settled();
  assert.equal(await f.buyer.reconcile(), undefined);
  assert.ok(f.f.buyer.pendingBlockRequest());
});
