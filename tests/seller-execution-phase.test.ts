import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { SELLER_CHANNEL_DIAGNOSTICS as CHANNEL } from '@gyblos/node/constants';
import { startSellerSessions } from '@gyblos/node/seller-sessions';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  batchError,
  buildBatchExecutionRequest,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { sessionBlockDigest } from '@gyblos/protocol/session-blocks';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';
import type { BatchBlockExchange } from '@gyblos/transport-iroh/batch-server';

import { configureBlockEngine } from './support/batch-block-product';
import { batchDeferred } from './support/batch-deferred';
import { batchOfferFixture } from './support/batch-iroh-offer';
import { sessionRig } from './support/batch-session';

const canary = 'CANARY_SELLER_PHASE';
const failure = Object.freeze(new Error(canary));

async function fixture(t: TestContext, blockTargetTokens = 64) {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const f = await sessionRig({ depositAtomic: '10000', maxInFlight: 2 });
  cleanup.defer(() => rm(f.root, { recursive: true, force: true }));
  cleanup.defer(f.dispose);
  await f.open();
  const offers = await batchOfferFixture(f.terms, f.owner, f.now);
  configureBlockEngine(offers);
  const records: DiagnosticRecord[] = [];
  const { service, close } = await startSellerSessions({
    buyerNodeId: f.terms.buyerNodeId,
    owner: f.terms.owner,
    nodeId: f.terms.sellerNodeId,
    description: f.terms,
    blockWindow: 2,
    backend: {
      inspect: async () => ({
        terms: f.terms,
        snapshot: f.seller().snapshot(),
        pending: false,
        recoverable: false,
        lastActivity: 0,
      }),
      create: async () => f.seller(),
    },
    offers: () => [offers.live],
    now: f.now,
    blockTargetTokens,
    diagnostics: (record) => {
      records.push(record);
      throw failure;
    },
  });
  cleanup.defer(close);
  const channel = f.seller().snapshot().channelId;
  const execute = async (
    id: number,
    blocks: BatchBlockExchange,
    signal = t.signal,
    halt?: AbortSignal,
  ) => {
    const params = buildBatchExecutionRequest(
      channel,
      await offers.quote(id, { blockWindow: 2 }),
      offers.input,
    );
    const result: unknown = await service
      .exchange(
        {
          version: BATCH_CHANNEL.version,
          requestId: params.requestId,
          method: BATCH_METHODS.EXECUTE,
          params,
        },
        f.terms.buyerNodeId,
        signal,
        undefined,
        blocks,
        true,
        undefined,
        undefined,
        halt,
      )
      .catch((error: unknown) => error);
    assert.ok(result instanceof Error);
    for (const secret of [
      canary,
      params.requestId,
      channel,
      f.terms.buyerNodeId,
    ])
      assert.ok(!JSON.stringify(records).includes(secret));
    return result;
  };
  return { f, offers, records, execute };
}

for (const prefix of [false, true])
  void test(
    'H63 a recovered engine stop cannot label a later failure, signed prefix=' +
      String(prefix),
    { timeout: 15000 },
    async (t) => {
      const { f, offers, records, execute } = await fixture(t, 2);
      const halt = new AbortController();
      const seller = f.seller();
      const checkpoint = seller.checkpoint.bind(seller);
      let terminals = 0;
      t.mock.method(
        seller,
        'checkpoint',
        async (intent: Parameters<typeof checkpoint>[0]) => {
          if (!intent.terminal) return checkpoint(intent);
          terminals++;
          throw failure;
        },
      );
      offers.generate(async (input) => {
        if (prefix) await input.onText?.('aa ');
        halt.abort(failure);
        throw failure;
      });
      const exchange: BatchBlockExchange = async (frame, accept) => {
        const { requestId, requestDigest, bill, index, usage } = frame;
        await f.buyer.beginBlocks({
          requestId,
          requestDigest,
          maxAtomic: bill.maxAtomic,
        });
        const intent = {
          index,
          usage,
          bill,
          terminal: false,
          digest: await sessionBlockDigest(frame),
        };
        const voucher = await f.buyer.approveBlock(intent, '32');
        await accept(voucher);
        await f.buyer.acknowledgeBlock(intent);
      };
      const result = await execute(1, exchange, t.signal, halt.signal);
      assert.equal(halt.signal.aborted, true);
      assert.equal(offers.generations(), 1);
      assert.equal(terminals, prefix ? 1 : 0);
      for (const side of [f.buyer, seller])
        assert.equal(side.snapshot().cumulativeAtomic, prefix ? '32' : '0');
      assert.equal(
        batchError(result).code,
        prefix ? PAID_EXECUTION_CODES.INTERNAL : SESSION_CODES.REQUEST_DECLINED,
      );
      assert.deepEqual(
        records.map(({ phase }) => phase),
        [prefix ? CHANNEL.writerPhase : CHANNEL.phase],
      );
    },
  );

void test('H63 a payment acceptance failure inside a stream keeps the writer phase', async (t) => {
  const { f, records, execute } = await fixture(t);
  const rejected = t.mock.method(f.seller(), 'acceptBlock', async () => {
    throw failure;
  });
  const seen = await execute(1, async (frame, accept) => {
    await accept({
      channelId: frame.channelId,
      maxClaimableAmount: frame.bill.cumulativeAtomic,
      expiresAt: f.terms.expiresAt,
      signature: canary,
    });
  });
  assert.equal(batchError(seen).code, PAID_EXECUTION_CODES.INTERNAL);
  assert.equal(rejected.mock.callCount(), 1);
  assert.equal(f.seller().snapshot().cumulativeAtomic, '0');
  assert.deepEqual(
    records.map(({ phase }) => phase),
    [CHANNEL.writerPhase],
  );
});

void test('H63 a stopped block exchange keeps cancellation and suppresses sensitive metadata', async (t) => {
  const { f, records, execute, offers } = await fixture(t);
  const stop = new AbortController();
  const error = await execute(
    1,
    async () => {
      stop.abort(new DOMException(canary, 'AbortError'));
      stop.signal.throwIfAborted();
    },
    stop.signal,
  );
  assert.equal(batchError(error).code, PAID_EXECUTION_CODES.CANCELLED);
  assert.equal(offers.generations(), 1);
  assert.equal(f.seller().snapshot().cumulativeAtomic, '0');
  assert.deepEqual(
    records.map(({ phase }) => phase),
    [CHANNEL.streamPhase],
  );
});

for (const point of [CHANNEL.writerPhase, CHANNEL.streamPhase])
  void test(
    'H63 an interrupted ' +
      point +
      ' is distinct from a concurrent model failure even with a throwing sink',
    { timeout: 15000 },
    async (t) => {
      const { f, offers, records, execute } = await fixture(t);
      const entered = batchDeferred<void>();
      const release = batchDeferred<void>();
      const engine = offers.live.engine;
      const generate = engine.generate.bind(engine);
      let runs = 0;
      engine.generate = async (input) => {
        if (++runs !== 1) return generate(input);
        entered.resolve();
        await release.promise;
        throw failure;
      };
      if (point === CHANNEL.writerPhase)
        t.mock.method(f.seller(), 'checkpoint', async () => {
          throw failure;
        });
      let exchanges = 0;
      const interrupted = async () => {
        exchanges++;
        throw failure;
      };
      const first = execute(1, interrupted);
      try {
        await Promise.race([entered.promise, first]);
        assert.equal(runs, 1);
        const error = await execute(2, interrupted);
        assert.equal(batchError(error).code, PAID_EXECUTION_CODES.INTERNAL);
        assert.equal(exchanges, point === CHANNEL.streamPhase ? 1 : 0);
      } finally {
        release.resolve();
        await first;
      }
      assert.equal(batchError(await first).code, PAID_EXECUTION_CODES.ENGINE);
      assert.equal(runs, 2);
      assert.equal(f.seller().snapshot().cumulativeAtomic, '0');
      assert.deepEqual(f.calls, ['deposit']);
      assert.deepEqual(
        records.map(({ phase, code }) => [phase, code]),
        [
          [point, CHANNEL.unknownCode],
          [CHANNEL.modelPhase, PAID_EXECUTION_CODES.ENGINE],
        ],
      );
      assert.notEqual(records[0]!.correlationId, records[1]!.correlationId);
    },
  );
