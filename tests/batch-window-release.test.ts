import assert from 'node:assert/strict';
import { test } from 'node:test';

import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import { BUYER_ADMISSION_DIAGNOSTICS } from '@gyblos/node/constants';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  batchChannelResponse,
  matchBatchChannelResponse,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import { BLOCK_TEXT, blockProduct } from './support/batch-block-product';
import { batchDeferred } from './support/batch-deferred';

void test('H60 failed admission cleanup retains the hold, preserves cancellation and reports no payload', async (t) => {
  const records: DiagnosticRecord[] = [];
  const f = await blockProduct({
    maxInFlight: 2,
    diagnostics: (record) => {
      records.push(record);
      throw new Error('synthetic sink failure');
    },
  });
  t.after(f.close);
  const { buyer } = f.f;
  const stop = new AbortController();
  const { beginBlocks } = buyer;
  t.mock.method(
    buyer,
    'beginBlocks',
    async (...args: Parameters<typeof beginBlocks>) => {
      const grant = await beginBlocks(...args);
      stop.abort();
      return grant;
    },
  );
  buyer.releaseDeclined = async () => {
    throw new Error('private-admission-canary');
  };
  const quote = await f.offers.quote(1);
  await assert.rejects(f.buyer.execute(quote, f.offers.input, stop.signal), {
    code: PAID_EXECUTION_CODES.CANCELLED,
  });
  assert.equal(f.offers.generations(), 0);
  assert.equal(buyer.snapshot().reservedAtomic, quote.offer.maxAtomic);
  assert.equal(f.f.seller().snapshot().reservedAtomic, '0');
  assert.deepEqual(
    records.map((record) => record.code),
    [BUYER_ADMISSION_DIAGNOSTICS.code],
  );
  assert.doesNotMatch(
    JSON.stringify(records),
    /private-admission-canary|synthetic input/,
  );
});

void test('H60 aborting during durable admission releases only the fresh unsent hold', async (t) => {
  const f = await blockProduct({ maxInFlight: 2 });
  t.after(f.close);
  const { buyer } = f.f;
  const seller = f.f.seller();
  const stop = new AbortController();
  const second = await f.offers.quote(2);
  const { beginBlocks } = buyer;
  t.mock.method(
    buyer,
    'beginBlocks',
    async (...args: Parameters<typeof beginBlocks>) => {
      const grant = await beginBlocks(...args);
      if (args[0].requestId === second.offer.requestId) stop.abort();
      return grant;
    },
  );
  await f.buyer.execute(await f.offers.quote(1), f.offers.input, t.signal);
  const sibling = f.f.request(3, '137');
  await buyer.beginBlocks(sibling);
  await seller.reserveBlocks(sibling, f.f.terms.buyerNodeId);
  await assert.rejects(f.buyer.execute(second, f.offers.input, stop.signal), {
    code: PAID_EXECUTION_CODES.CANCELLED,
  });
  assert.equal(f.offers.generations(), 1);
  assert.equal(buyer.snapshot().reservedAtomic, sibling.maxAtomic);
  assert.deepEqual(buyer.snapshot(), seller.snapshot());
  const next = await f.buyer.execute(
    await f.offers.quote(4),
    f.offers.input,
    t.signal,
  );
  assert.equal(next.text, BLOCK_TEXT);
  assert.equal(buyer.snapshot().reservedAtomic, sibling.maxAtomic);
  assert.equal(buyer.snapshot().cumulativeAtomic, '160');
  assert.deepEqual(buyer.snapshot(), seller.snapshot());
  assert.deepEqual(f.f.calls, ['deposit']);
});

function refusalPair(signal: AbortSignal, both: () => void) {
  const ready = batchDeferred<void>();
  const release = () => ready.resolve();
  signal.addEventListener('abort', release, { once: true });
  let admitted = 0;
  return {
    admitted: () => admitted,
    async enter() {
      signal.throwIfAborted();
      if (++admitted === 2) {
        both();
        signal.removeEventListener('abort', release);
        release();
      }
      await ready.promise;
      signal.throwIfAborted();
    },
  };
}

void test('H60 cancellation unblocks the first admission when its sibling never arrives', async () => {
  const abort = new AbortController();
  const pair = refusalPair(abort.signal, () =>
    assert.fail('No second request'),
  );
  const waiting = pair.enter();
  abort.abort();
  const finished = await Promise.race([
    waiting.then(
      () => false,
      (error: unknown) => error === abort.signal.reason,
    ),
    new Promise<boolean>((resolve) => setImmediate(() => resolve(false))),
  ]);
  assert.ok(finished, 'The missing sibling left the first admission waiting');
  assert.equal(pair.admitted(), 1);
});

for (const sibling of [false, true])
  void test(
    `H60 simultaneous seller refusals release only the refused holds (sibling: ${sibling})`,
    { timeout: 15000 },
    async (t) => {
      const f = await blockProduct({ maxInFlight: 3 });
      t.after(f.close);
      const { buyer } = f.f;
      await f.buyer.execute(await f.offers.quote(1), f.offers.input, t.signal);
      const third = f.f.request(5, '137');
      if (sibling) {
        await buyer.beginBlocks(third);
        await f.f.seller().reserveBlocks(third, f.f.terms.buyerNodeId);
      }
      const { beginBlocks } = buyer;
      const pair = refusalPair(t.signal, () => f.offers.busy(true));
      t.mock.method(
        buyer,
        'beginBlocks',
        async (...args: Parameters<typeof beginBlocks>) => {
          const grant = await beginBlocks(...args);
          await pair.enter();
          return grant;
        },
      );
      const refused = await Promise.allSettled(
        [2, 3].map(async (id) =>
          f.buyer.execute(await f.offers.quote(id), f.offers.input, t.signal),
        ),
      );
      assert.equal(pair.admitted(), 2);
      assert.equal(f.offers.generations(), 1);
      assert.equal(
        buyer.snapshot().reservedAtomic,
        sibling ? third.maxAtomic : '0',
      );
      assert.deepEqual(buyer.snapshot(), f.f.seller().snapshot());
      for (const result of refused) {
        assert.equal(result.status, 'rejected');
        assert.ok(result.reason instanceof UnsentSellerBusyError);
      }
      f.offers.busy(false);
      const next = await f.buyer.execute(
        await f.offers.quote(4),
        f.offers.input,
        t.signal,
      );
      assert.equal(next.text, BLOCK_TEXT);
      assert.equal(buyer.snapshot().cumulativeAtomic, '160');
      assert.deepEqual(buyer.snapshot(), f.f.seller().snapshot());
      assert.deepEqual(f.f.calls, ['deposit']);
    },
  );

void test('H60 an equal sibling amount cannot prove the rejected request absent', async (t) => {
  const f = await blockProduct({ maxInFlight: 2 });
  t.after(f.close);
  await f.buyer.execute(await f.offers.quote(1), f.offers.input, t.signal);
  const quote = await f.offers.quote(2);
  const { buyer } = f.f;
  const seller = f.f.seller();
  const { reserveBlocks } = seller;
  const sibling = f.f.request(3, quote.offer.maxAtomic);
  await buyer.beginBlocks(sibling);
  t.mock.method(
    seller,
    'reserveBlocks',
    async (...args: Parameters<typeof reserveBlocks>) => {
      await reserveBlocks(...args);
      return sessionFail(SESSION_CODES.BUSY);
    },
  );
  const { releaseDeclined } = buyer;
  assert.ok(releaseDeclined);
  let releases = 0;
  buyer.releaseDeclined = async (...args) => {
    releases++;
    await releaseDeclined(...args);
  };
  await assert.rejects(
    f.buyer.execute(quote, f.offers.input, t.signal),
    (error) => !(error instanceof UnsentSellerBusyError),
  );
  assert.equal(releases, 0);
  assert.equal(seller.snapshot().reservedAtomic, quote.offer.maxAtomic);
  assert.equal(buyer.snapshot().reservedAtomic, '400');
  assert.equal(f.offers.generations(), 1);
  assert.deepEqual(f.f.calls, ['deposit']);
});

void test('H60 absence requires the same channel, RPC digest and target, including with older sellers', async (t) => {
  const f = await blockProduct({ maxInFlight: 2 });
  t.after(f.close);
  await f.buyer.execute(await f.offers.quote(1), f.offers.input, t.signal);
  const snapshot = f.f.seller().snapshot();
  const { channelId } = snapshot;
  const absentRequestId = f.f.request(2).requestId;
  const header = {
    version: BATCH_CHANNEL.version,
    requestId: f.f.request(3).requestId,
    method: BATCH_METHODS.SNAPSHOT,
  };
  const query = (target: string) =>
    parseBatchChannelRequest({
      ...header,
      params: { channelId, absentRequestId: target },
    });
  const request = query(absentRequestId);
  const old = parseBatchChannelRequest({ ...header, params: { channelId } });
  const result = { snapshot, absentRequestId };
  const proof = await batchChannelResponse(request, result);
  const ordinary = await batchChannelResponse(old, { snapshot });
  assert.deepEqual(
    (await matchBatchChannelResponse(proof, request)).result,
    result,
  );
  await assert.rejects(matchBatchChannelResponse(ordinary, request));
  await assert.rejects(
    matchBatchChannelResponse({ ...proof, result: { snapshot } }, request),
  );
  await assert.rejects(
    matchBatchChannelResponse(
      { ...proof, result: { ...result, absentRequestId: header.requestId } },
      request,
    ),
  );
  await assert.rejects(
    matchBatchChannelResponse(
      {
        ...proof,
        result: {
          ...result,
          snapshot: { ...snapshot, channelId: f.f.terms.buyer },
        },
      },
      request,
    ),
  );
  await assert.rejects(
    matchBatchChannelResponse(proof, query(header.requestId)),
  );
  await assert.rejects(matchBatchChannelResponse(proof, old));
  assert.throws(() => query('short'));
  assert.throws(() =>
    parseBatchChannelRequest({ ...request, method: BATCH_METHODS.CLOSE }),
  );
});
