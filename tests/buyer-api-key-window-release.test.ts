import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import {
  executeApiKeySession,
  reserveApiKey,
} from '@gyblos/buyer/api-key-execution';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { createBuyerBatchSession } from '@gyblos/node/batch-buyer';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import {
  declinedKeyCharge,
  unrecordedKeyCharge,
} from '@gyblos/payments-upto/batch-session';
import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { blockProduct, blockTestMeter } from './support/batch-block-product';

async function keyed(t: TestContext, beforeExecute?: () => void) {
  const fixture = await blockProduct({ maxInFlight: 3 });
  const { f, offers } = fixture;
  const { terms } = f;
  const scope = {
    network: terms.network,
    mint: terms.mint,
    payer: terms.buyer,
  };
  let saved: string | undefined;
  const files = {
    read: async () => saved,
    write: async (value: string) => {
      saved = value;
    },
  };
  const keys = await createBuyerApiKeys({ files, scope });
  const key = await keys.create('Synthetic', '1000');
  const sibling = await keys.create('Sibling', '1000');
  const operation = keys.operation(key.id);
  const other = keys.operation(sibling.id);
  const quote = await offers.quote(1);
  const id = quote.offer.requestId;
  const stop = new AbortController();
  const halt = new AbortController();
  let digest = '';
  const buyer = createBuyerBatchSession({
    ...fixture.wire,
    terms,
    buyer: f.buyer,
    meter: blockTestMeter,
    now: f.now,
    unresolved: async () => false,
    verify: async () => {},
    observe: f.sellerOptions.observe,
    openingQuote: quote,
    transport: { beforeExecute },
    stopping: () => ({ halt: halt.signal }),
    credentialId: () => key.id,
    beforeInference: async (requestId, _ref, executionDigest) => {
      digest = executionDigest;
      await operation.bindExecution(requestId, executionDigest);
    },
    unsentRelease: (requestId) =>
      requestId === id ? operation.releaseUnsent : undefined,
  });
  t.after(async () => {
    await buyer.disconnect();
    await buyer.settled();
    await keys.close();
    await fixture.close();
    await rm(f.root, { recursive: true });
  });
  await reserveApiKey(other, await offers.quote(2));
  await reserveApiKey(operation, quote);
  const execute = () =>
    executeApiKeySession(operation, terms.sellerNodeId, () =>
      buyer.execute(quote, offers.input, stop.signal),
    );
  const review = (executionDigest = digest) =>
    declinedKeyCharge(
      f.buyerOptions.paths,
      {
        sellerNodeId: terms.sellerNodeId,
        requestId: id,
        maxAtomic: quote.offer.maxAtomic,
        executionDigest,
      },
      scope,
      terms.buyerNodeId,
    );
  const held = async (expected: string) => {
    const { keys: rows } = await keys.snapshot();
    assert.equal(
      rows.find((row) => row.id === sibling.id)?.reservedAtomic,
      '200',
    );
    assert.equal(rows.find((row) => row.id === key.id)?.spentAtomic, '0');
    assert.equal(
      rows.find((row) => row.id === key.id)?.reservedAtomic,
      expected,
    );
  };
  return {
    ...fixture,
    keys,
    files,
    scope,
    operation,
    execute,
    review,
    held,
    stop,
    halt,
    id,
    key,
    sibling,
  };
}

void test('H71 admission cancellation releases only the matching delegated key after the unsent grant is removed', async (t) => {
  const f = await keyed(t);
  const { beginBlocks } = f.f.buyer;
  t.mock.method(
    f.f.buyer,
    'beginBlocks',
    async (...args: Parameters<typeof beginBlocks>) => {
      const grant = await beginBlocks(...args);
      f.stop.abort();
      return grant;
    },
  );
  await assert.rejects(f.execute(), { code: PAID_EXECUTION_CODES.CANCELLED });
  assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
  assert.equal(f.offers.generations(), 0);
  await f.held('0');
});

void test('H71 an interrupted unsigned request releases its delegated budget only after exact seller proof', async (t) => {
  const f = await keyed(t);
  f.offers.generate(async () => {
    throw new BatchChannelError(PAID_EXECUTION_CODES.TIMEOUT);
  });
  await assert.rejects(f.execute());
  assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
  assert.equal(f.f.seller().snapshot().reservedAtomic, '0');
  await f.held('0');
  assert.equal(await f.review(), '0');
  assert.equal(await f.review('e'.repeat(64)), undefined);
});

void test('H71 an unproven release retains its delegated budget when cancellation races with the seller proof', async (t) => {
  const f = await keyed(t);
  const { exchange } = f.service;
  let refused = false;
  t.mock.method(
    f.service,
    'exchange',
    async (...args: Parameters<typeof exchange>) => {
      if (args[0].method === BATCH_METHODS.EXECUTE) {
        refused = true;
        throw new BatchChannelError(PAID_EXECUTION_CODES.BUSY);
      }
      if (refused && args[0].method === BATCH_METHODS.SNAPSHOT) {
        f.halt.abort();
        throw new BatchChannelError(PAID_EXECUTION_CODES.INTERNAL);
      }
      return exchange(...args);
    },
  );
  await assert.rejects(f.execute());
  assert.equal(f.halt.signal.aborted, true);
  assert.equal(f.f.buyer.snapshot().reservedAtomic, '200');
  await f.held('200');
});

void test('H71 late release cannot settle another key, request, seller, execution or amount', async (t) => {
  const f = await keyed(t);
  const bound = {
    keyId: f.key.id,
    requestId: f.id,
    sellerNodeId: f.f.terms.sellerNodeId,
    maxAtomic: '200',
    executionDigest: 'a'.repeat(64),
  };
  await f.operation.bindExecution(f.id, bound.executionDigest);
  for (const mismatch of [
    { keyId: f.sibling.id },
    { requestId: f.f.request(7).requestId },
    { sellerNodeId: 'e'.repeat(64) },
    { executionDigest: 'b'.repeat(64) },
    { maxAtomic: '201' },
  ]) {
    await assert.rejects(f.operation.releaseUnsent({ ...bound, ...mismatch }));
    await f.held('200');
  }
  await f.operation.releaseUnsent(bound);
  await f.held('0');
  await assert.rejects(f.operation.releaseUnsent(bound));
});

void test('H71 delayed reconciliation recognizes only an exact retained window release digest', async (t) => {
  const f = await keyed(t);
  await f.f.open();
  const row = { ...f.f.request(41), requestId: f.id };
  await f.f.buyer.beginBlocks(row);
  await f.f.buyer.releaseDeclined!(f.f.buyer.snapshot().channelId, row, true);
  assert.equal(await f.review(row.requestDigest), '0');
  assert.equal(await f.review('b'.repeat(64)), undefined);
});

void test('H71 cancellation between admission and the first transport write frees only the matching key', async (t) => {
  const f = await keyed(t, () => {
    throw new BatchChannelError(PAID_EXECUTION_CODES.CANCELLED);
  });
  await assert.rejects(f.execute(), { code: PAID_EXECUTION_CODES.CANCELLED });
  assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
  assert.equal(f.f.seller().snapshot().reservedAtomic, '0');
  assert.equal(f.offers.generations(), 0);
  await f.held('0');
});

void test('H71 restarting between an unsent release and its key write proves absence against the pool only after restart', async (t) => {
  const f = await keyed(t);
  const { beginBlocks } = f.f.buyer;
  t.mock.method(
    f.f.buyer,
    'beginBlocks',
    async (...args: Parameters<typeof beginBlocks>) => {
      const grant = await beginBlocks(...args);
      f.stop.abort();
      return grant;
    },
  );
  let cuts = 0;
  t.mock.method(f.operation, 'releaseUnsent', async () => {
    cuts++;
    throw new Error('synthetic interruption before key write');
  });
  await assert.rejects(f.execute(), { code: PAID_EXECUTION_CODES.CANCELLED });
  assert.equal(cuts, 1);
  assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
  assert.equal(await f.review(), undefined);
  await f.held('200');
  await f.keys.close();
  const pool = batchPoolPathsIn({ GYBLOS_HOME: f.f.root });
  const keys = await createBuyerApiKeys({
    files: f.files,
    scope: f.scope,
    confirmCharge: async (ref, scope, _signal, earlierRun) => {
      if (ref.requestId !== f.id) return undefined;
      const released = await declinedKeyCharge(
        f.f.buyerOptions.paths,
        ref,
        scope,
        f.f.terms.buyerNodeId,
      );
      if (released !== undefined) return released;
      return earlierRun ? unrecordedKeyCharge(pool, ref) : undefined;
    },
  });
  try {
    assert.equal((await keys.snapshot()).blocked, true);
    await keys.reconcileAbandoned(true);
    const rows = (await keys.snapshot()).keys;
    assert.equal(rows.find((row) => row.id === f.key.id)?.reservedAtomic, '0');
    assert.equal(rows.find((row) => row.id === f.key.id)?.spentAtomic, '0');
    assert.equal(
      rows.find((row) => row.id === f.sibling.id)?.reservedAtomic,
      '200',
    );
  } finally {
    await keys.close();
  }
});

void test('H71 a conflicting released digest cannot become unrecorded proof after restart', async (t) => {
  const f = await keyed(t);
  await f.f.open();
  const row = { ...f.f.request(41), requestId: f.id };
  await f.f.buyer.beginBlocks(row);
  await f.f.buyer.releaseDeclined!(f.f.buyer.snapshot().channelId, row, true);
  const ref = {
    sellerNodeId: f.f.terms.sellerNodeId,
    requestId: f.id,
    executionDigest: 'e'.repeat(64),
  };
  assert.equal(
    await unrecordedKeyCharge(batchPoolPathsIn({ GYBLOS_HOME: f.f.root }), ref),
    undefined,
  );
});

void test('H71 cancellation while binding the execution before admission frees the exact delegated budget', async (t) => {
  const f = await keyed(t);
  const { bindExecution } = f.operation;
  t.mock.method(
    f.operation,
    'bindExecution',
    async (...args: Parameters<typeof bindExecution>) => {
      await bindExecution(...args);
      f.stop.abort();
    },
  );
  const begin = t.mock.method(f.f.buyer, 'beginBlocks');
  await assert.rejects(f.execute(), { code: PAID_EXECUTION_CODES.CANCELLED });
  assert.equal(begin.mock.callCount(), 0);
  assert.equal(f.offers.generations(), 0);
  assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
  await f.held('0');
});
