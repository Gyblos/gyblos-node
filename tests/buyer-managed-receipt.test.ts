import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { managedBuyer } from '@gyblos/gateway/host';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { BUYER_API_KEY_STORAGE } from '@gyblos/node/constants';
import {
  BUYER_KEY_CHARGE,
  BUYER_KEY_CODES,
  BuyerApiKeyError,
} from '@gyblos/protocol/buyer-api-keys';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';

import { asMap } from './support/gateway';
import { ask, binding, fixture } from './support/gateway-managed-buyer';

void test('a final managed approval is recoverable by its delegated caller after losing the response', async (t) => {
  const f = await fixture(t);
  const service = managedBuyer(f.settingsHost);
  const job = ask();
  const request = {
    ...binding(job),
    authorization: f.headers.authorization,
    'gyblos-managed-receipt': '1',
  };
  const lookup = (patch: Record<string, string> = {}) =>
    fetch(f.url, { headers: { ...request, ...patch } });
  assert.equal((await lookup()).ok, false);
  const original = await service.run('chat', job, new AbortController().signal);
  assert.equal(original.status, 200);
  const result = await asMap(original);
  const saved = f.writes.at(-1);
  assert.ok(saved);
  const next = await lookup();
  assert.equal(next.status, 200);
  assert.equal(next.headers.get('cache-control'), 'no-store');
  assert.equal(next.headers.get('x-request-id'), job.requestId);
  assert.deepEqual(await asMap(next), {
    lineId: job.requestId,
    seller: job.seller,
    model: job.chat.model,
    choices: [{ finish_reason: 'stop' }],
    usage: result.usage,
    gyblos_execution: 'paid',
    gyblos_payment: result.gyblos_payment,
  });
  assert.doesNotMatch(
    saved,
    /private-synthetic-canary|synthetic response|gyb_/,
  );
  const other = await f.keys.create('second', '100');
  const overrides: Record<string, string>[] = [
    { authorization: 'Bearer ' + other.secret },
    { 'x-request-id': randomUUID() },
    { 'gyblos-managed-model': 'other' },
    { 'gyblos-managed-input-per-mtok': '200000' },
    { 'gyblos-managed-cached-input-per-mtok': '0' },
    { 'gyblos-managed-max-atomic': '101' },
    { 'gyblos-managed-receipt': 'true' },
    { origin: 'https://invalid.example' },
  ];
  for (const override of overrides)
    assert.equal((await lookup(override)).ok, false);
  const again = await service
    .run('chat', job, new AbortController().signal)
    .catch(() => undefined);
  assert.ok(!again?.ok);
  assert.deepEqual(f.accepted, [f.key.id]);
  const scope = (await f.keys.snapshot()).scope;
  const restored = await createBuyerApiKeys({
    scope,
    files: { read: async () => saved, write: async () => assert.fail() },
  });
  t.after(() => restored.close());
  assert.equal(
    restored.managedReceipt(f.key.id, job.requestId)?.session.approvedAtomic,
    '1',
  );
  await f.keys.revoke(f.key.id);
  assert.ok(!(await lookup()).ok);
  await assert.rejects(
    createBuyerApiKeys({
      scope,
      files: {
        read: async () =>
          saved.replace('"cumulativeAtomic":"1"', '"cumulativeAtomic":"9999"'),
        write: async () => assert.fail(),
      },
    }),
  );
});

void test('a receipt header never dispatches inference even with a valid preflight', async (t) => {
  const f = await fixture(t);
  const tag = (await fetch(f.url, { headers: f.headers })).headers.get('etag');
  assert.ok(tag);
  const response = await fetch(f.url, {
    method: 'POST',
    headers: {
      ...f.headers,
      'if-match': tag,
      'gyblos-managed-receipt': '1',
      'content-type': 'application/json',
    },
    body: JSON.stringify(ask().chat),
  });
  assert.ok(!response.ok);
  assert.deepEqual(f.accepted, []);
});

void test('the requested limit stays bound even when the local policy is tighter', async (t) => {
  const f = await fixture(t);
  const job = { ...ask(), maxAtomic: '550' };
  const service = managedBuyer(f.settingsHost);
  const result = await service.run('chat', job, new AbortController().signal);
  assert.equal(result.status, 200);
  await result.text();
  const lookup = (maximum: string) =>
    fetch(f.url, {
      headers: {
        authorization: f.headers.authorization,
        ...binding(job),
        'gyblos-managed-receipt': '1',
        'gyblos-managed-max-atomic': maximum,
      },
    });
  assert.equal((await lookup(job.maxAtomic)).status, 200);
  assert.equal((await lookup('551')).ok, false);
});
void test('receipt rotation preserves the ledger and outstanding holds across reopen', async (t) => {
  const f = await fixture(t);
  const limit = 128;
  const ids = Array.from({ length: limit + 1 }, () => randomUUID());
  const seller = 'a'.repeat(64);
  const ongoing = f.keys.operation(f.key.id);
  t.after(() => ongoing.abandon());
  const reserve = (requestId: string) => ({
    requestId,
    managedRequestId: requestId,
    maxAtomic: '1',
    requestDigest: seller,
    sellerNodeId: seller,
  });
  await ongoing.reserve(reserve(randomUUID()));
  for (const [i, id] of ids.entries()) {
    const op = f.keys.operation(f.key.id);
    await op.reserve(reserve(id));
    await op.complete('1', BUYER_KEY_CHARGE.APPROVED, {
      bindingDigest: seller,
      finishReason: ENGINE_DONE_REASONS.STOP,
      usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 0 },
      session: {
        approvedAtomic: '1',
        cumulativeAtomic: String(i + 1),
        depositAtomic: '1000',
      },
    });
    op.abandon();
  }
  const restored = await createBuyerApiKeys({
    scope: (await f.keys.snapshot()).scope,
    files: {
      read: async () => f.writes.at(-1),
      write: async () => assert.fail(),
    },
  });
  t.after(() => restored.close());
  assert.equal(restored.managedReceipt(f.key.id, ids[0]!), undefined);
  assert.equal(
    restored.managedReceipt(f.key.id, ids[1]!)?.session.cumulativeAtomic,
    '2',
  );
  assert.equal(
    restored.managedReceipt(f.key.id, ids.at(-1)!)?.usage.cachedInputTokens,
    0,
  );
  const state = (await restored.snapshot()).keys[0]!;
  assert.equal(state.approvedAtomic, String(ids.length));
  assert.equal(state.reservedAtomic, '1');
});

void test('G02 an unavailable delegated ledger refuses lookup without disrupting the HTTP service', async (t) => {
  const f = await fixture(t);
  const request = ask();
  const result = await managedBuyer(f.settingsHost).run(
    'chat',
    request,
    new AbortController().signal,
  );
  assert.equal(result.status, 200);
  await result.text();
  assert.ok(f.keys.managedReceipt(f.key.id, request.requestId));
  Object.freeze(f.writes);
  await assert.rejects(f.keys.create('fails', '100'));
  assert.equal(f.keys.managedReceipt(f.key.id, request.requestId), undefined);
  const response = await fetch(f.url, {
    headers: {
      ...binding(request),
      authorization: f.headers.authorization,
      'gyblos-managed-receipt': '1',
    },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 503);
  assert.doesNotMatch(
    await response.text(),
    /approvedAtomic|session|synthetic response/,
  );
  assert.deepEqual(f.accepted, [f.key.id]);
});

void test('G02 ledger pressure refuses new reservations before dropping any retained approval', async (t) => {
  const scope = {
    network: 'synthetic',
    mint: '1'.repeat(32),
    payer: '2'.repeat(32),
  };
  let saved: string | undefined;
  const files = {
    read: async () => saved,
    write: async (text: string) => {
      assert.ok(Buffer.byteLength(text) <= BUYER_API_KEY_STORAGE.MAX_BYTES);
      saved = text;
    },
  };
  const keys = await createBuyerApiKeys({ files, scope });
  t.after(() => keys.close());
  const key = await keys.create('managed', '1000');
  const busy = await keys.create('concurrent', '1000');
  const seller = 'a'.repeat(64);
  const reserve = (requestId: string) => ({
    requestId,
    maxAtomic: '1',
    requestDigest: seller,
    sellerNodeId: seller,
  });
  const ids = Array.from({ length: BUYER_API_KEY_STORAGE.MAX_RECEIPTS }, () =>
    randomUUID(),
  );
  const approval = (amount: number) => ({
    bindingDigest: seller,
    finishReason: ENGINE_DONE_REASONS.STOP,
    usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 0 },
    session: {
      approvedAtomic: '1',
      cumulativeAtomic: String(amount),
      depositAtomic: '1000',
      continuation: { sellerNodeId: seller, depositAtomic: '1000' },
    },
  });
  const completing = [];
  const inFlight = 16;
  for (const [i, id] of ids.entries()) {
    const op = keys.operation(key.id);
    await op.reserve({ ...reserve(id), managedRequestId: id });
    if (i < ids.length - inFlight)
      await op.complete('1', BUYER_KEY_CHARGE.APPROVED, approval(i + 1));
    else completing.push({ op, id, amount: i + 1 });
  }
  let pending = 0;
  for (; pending < 500; pending++) {
    const requestId = randomUUID().padStart(128, '0');
    const op = keys.operation(busy.id);
    try {
      await op.reserve(reserve(requestId));
    } catch (error) {
      assert.ok(error instanceof BuyerApiKeyError);
      assert.equal(error.code, BUYER_KEY_CODES.CAPACITY);
      break;
    }
    await op.bindExecution(requestId, seller);
  }
  assert.equal(
    keys.managedReceipt(key.id, ids[0]!)?.session.cumulativeAtomic,
    '1',
  );
  assert.ok(pending > 0 && pending < 500);
  for (const { op, id, amount } of completing) {
    await op.bindExecution(id, seller);
    await op.complete('1', BUYER_KEY_CHARGE.APPROVED, approval(amount));
  }
  await keys.close();
  const reopened = await createBuyerApiKeys({ files, scope });
  t.after(() => reopened.close());
  for (const [i, id] of ids.entries())
    assert.equal(
      reopened.managedReceipt(key.id, id)?.session.cumulativeAtomic,
      String(i + 1),
    );
  const state = await reopened.snapshot();
  assert.equal(state.keys[0]?.approvedAtomic, String(ids.length));
  assert.equal(state.keys[1]?.reservedAtomic, String(pending));
});
