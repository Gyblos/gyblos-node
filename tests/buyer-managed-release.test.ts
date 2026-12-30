import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';

import { executeApiKey } from '@gyblos/buyer/api-key-execution';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { BUYER_API_KEY_STORAGE } from '@gyblos/node/constants';
import { BUYER_KEY_CHARGE } from '@gyblos/protocol/buyer-api-keys';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';

const seller = 'a'.repeat(64);
const executionDigest = 'e'.repeat(64);
const limit = (requestId: string) => ({
  requestId,
  seller,
  model: 'private-synthetic-model',
  maximum: '2',
  requestedMaximum: '5',
  prices: { inputAtomicPerMtok: '100', outputAtomicPerMtok: '200' },
});
const quote = () => ({
  requestId: randomUUID(),
  requestDigest: 'd'.repeat(64),
  maxAtomic: '1',
  sellerNodeId: seller,
});

async function setup(t: TestContext) {
  const scope = {
    network: 'synthetic',
    mint: '1'.repeat(32),
    payer: '2'.repeat(32),
  };
  const writes: string[] = [];
  const reopen = async (text = writes.at(-1)) => {
    const keys = await createBuyerApiKeys({
      scope,
      files: {
        read: async () => text,
        write: async (value) => {
          writes.push(value);
        },
      },
    });
    t.after(() => keys.close());
    return keys;
  };
  const keys = await reopen();
  const { id } = await keys.create('test', '1000');
  async function release(
    requestId: string | undefined,
    cancel = true,
    bound = true,
  ) {
    const controller = new AbortController();
    const stopped = Error('stopped');
    await assert.rejects(
      executeApiKey(
        keys,
        id,
        controller.signal,
        async (_signal, permission) => {
          assert.ok(permission);
          const request = quote();
          await permission.reserve(request);
          const { requestDigest: _digest, ...binding } = request;
          await permission.bindExecution(request.requestId, executionDigest);
          if (cancel) controller.abort();
          const ref = { ...binding, keyId: id, executionDigest };
          await permission.releaseUnsent(bound ? ref : undefined);
          throw stopped;
        },
        requestId ? limit(requestId) : undefined,
      ),
      (error) => error === stopped,
    );
  }
  return { keys, writes, id, release, reopen };
}

void test('ordinary delegated cancellation, retryable release and an unbound callback preserve the original v1 ledger', async (t) => {
  const f = await setup(t);
  const initial = f.writes.at(-1);
  await f.release(undefined);
  assert.equal(f.writes.at(-1), initial);
  await f.release(randomUUID(), false);
  assert.equal(f.writes.at(-1), initial);
  await f.release(randomUUID(), true, false);
  assert.equal(f.writes.at(-1), initial);
});

void test('the exact cancelled managed release is atomic with the hold and fences replay across restart', async (t) => {
  const f = await setup(t);
  const requestId = randomUUID();
  const before = f.writes.length;
  await f.release(requestId);
  assert.equal(f.writes.length - before, 3);
  const text = f.writes.at(-1)!;
  assert.match(text, /"managedReleases":/);
  assert.doesNotMatch(
    text,
    /synthetic-model|gyb_|gyblos_payment|inputAtomicPerMtok/,
  );
  const keys = await f.reopen();
  const release = keys.managedRelease(f.id, requestId);
  assert.equal(release?.executionDigest, executionDigest);
  assert.equal(keys.managedReceipt(f.id, requestId), undefined);
  assert.equal(keys.managedRelease(f.id, randomUUID()), undefined);
  const other = await keys.create('other', '100');
  assert.equal(keys.managedRelease(other.id, requestId), undefined);
  await assert.rejects(
    keys.operation(f.id).reserve({ ...quote(), managedRequestId: requestId }),
  );
  await keys.revoke(f.id);
  assert.equal(keys.managedRelease(f.id, requestId), undefined);
  await assert.rejects(f.reopen(text.replace(executionDigest, 'invalid')));
  const duplicate = text.replace(
    /"managedReleases":\[(\{[^\]]+\})\]/u,
    '"managedReleases":[$1,$1]',
  );
  await assert.rejects(f.reopen(duplicate));
});

void test('a mismatched channel release or a failed ledger write never creates recoverable zero evidence', async (t) => {
  const f = await setup(t);
  const id = randomUUID();
  const controller = new AbortController();
  await assert.rejects(
    executeApiKey(
      f.keys,
      f.id,
      controller.signal,
      async (_signal, permission) => {
        assert.ok(permission);
        const request = quote();
        await permission.reserve(request);
        await permission.bindExecution(request.requestId, executionDigest);
        controller.abort();
        const { requestDigest: _digest, ...binding } = request;
        const ref = { ...binding, keyId: f.id, executionDigest };
        for (const edit of [
          { requestId: randomUUID() },
          { sellerNodeId: 'b'.repeat(64) },
          { keyId: randomUUID() },
          { maxAtomic: '2' },
          { executionDigest: 'c'.repeat(64) },
        ])
          await assert.rejects(permission.releaseUnsent({ ...ref, ...edit }));
        Object.freeze(f.writes);
        await permission.releaseUnsent(ref);
        throw Error('unexpected release');
      },
      limit(id),
    ),
  );
  assert.equal((await f.keys.snapshot()).stopped, true);
  const reopened = await f.reopen();
  assert.equal((await reopened.snapshot()).keys[0]?.reservedAtomic, '1');
  assert.equal(f.writes.at(-1)?.includes('managedReleases'), false);
});

void test('rotating cancelled releases protects both the retained approval and the independent release horizon', async (t) => {
  const f = await setup(t);
  const paid = randomUUID();
  const op = f.keys.operation(f.id);
  await op.reserve({ ...quote(), managedRequestId: paid });
  await op.complete('1', BUYER_KEY_CHARGE.APPROVED, {
    bindingDigest: seller,
    finishReason: ENGINE_DONE_REASONS.STOP,
    usage: { inputTokens: 10, outputTokens: 1 },
    session: {
      approvedAtomic: '1',
      cumulativeAtomic: '1',
      depositAtomic: '1000',
    },
  });
  const ids = Array.from(
    { length: BUYER_API_KEY_STORAGE.MAX_RECEIPTS + 1 },
    () => randomUUID(),
  );
  for (const id of ids) await f.release(id);
  const reopened = await f.reopen();
  assert.equal(
    reopened.managedReceipt(f.id, paid)?.session.approvedAtomic,
    '1',
  );
  assert.match(f.writes.at(-1)!, /"managedReleases":/);
  assert.equal(reopened.managedRelease(f.id, ids[0]!), undefined);
  assert.equal(
    reopened.managedRelease(f.id, ids[1]!)?.executionDigest,
    executionDigest,
  );
  assert.equal(
    reopened.managedRelease(f.id, ids.at(-1)!)?.executionDigest,
    executionDigest,
  );
  assert.equal((await reopened.snapshot()).keys[0]?.spentAtomic, '1');
  await assert.rejects(f.reopen(f.writes.at(-1)!.replace(ids[1]!, paid)));
  Object.freeze(f.writes);
  await assert.rejects(reopened.create('fails', '1'));
  assert.equal(reopened.managedRelease(f.id, ids[1]!), undefined);
});
