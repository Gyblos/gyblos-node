import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import { MERCHANT_PATHS } from '@gyblos/gateway/merchant-transport';

import { batchDeferred } from './support/batch-deferred';
import { asMap } from './support/gateway';
import { order, topupPath } from './support/gateway-credits';
import {
  managedGateway,
  paidInput,
  paidReply,
  summaryPath,
} from './support/gateway-managed';
import { merchantFlow } from './support/gateway-merchant-flow';

async function accounts(t: TestContext) {
  const merchant = await merchantFlow(t, { actualHttp: true });
  const barrier = batchDeferred<void>();
  let admitted = 0;
  const f = await managedGateway(t, async (account, command, data, signal) => {
    assert.equal(account.id, 'managed-' + merchant.settings.sellerNodeId);
    if (++admitted === 2) barrier.resolve();
    await barrier.promise;
    return merchant.service().operator.run(command, data, signal);
  });
  const { capacity, maxBatchAtomic, ...price } = merchant.terms;
  assert.equal(maxBatchAtomic, merchant.rig.terms.depositAtomic);
  f.configure([
    {
      seller: merchant.settings.sellerNodeId,
      secret: f.seller.secret,
      transport: 'https',
      capacity,
      models: [{ ...price, alias: 'first' }],
    },
  ]);
  await f.fund();
  const guest = await f.session('guest');
  const first = await f.spend();
  const second = (await f.issue(true, guest)).secret;
  f.checkout.id = 'cs_' + randomUUID();
  f.checkout.payment_intent = 'pi_' + randomUUID();
  f.checkout.payment_status = 'unpaid';
  f.checkout.status = 'open';
  assert.equal((await f.request(topupPath, order(700), guest)).status, 200);
  f.markPaid();
  assert.equal((await f.webhook()).status, 200);
  assert.equal((await f.balance(guest)).availableMicros, 7_000_000);
  return { f, first, second, guest, merchant };
}

void test(
  'two signed-in workspaces spend only their own credits against one shared HTTPS buyer and one cumulative voucher',
  { timeout: 60000 },
  async (t) => {
    const { f, first, second, guest, merchant } = await accounts(t);
    const input = { ...paidInput, max_tokens: 1024 };
    const headers = { 'Idempotency-Key': 'the-same-scope-local-id' };
    const [one, two] = await Promise.all([
      f.post(first, input, headers),
      f.post(second, { ...input, stream: true }, headers),
    ]);
    assert.equal(one.status, 200);
    assert.equal(two.status, 200);
    const a = one.headers.get('x-request-id');
    const b = two.headers.get('x-request-id');
    assert.ok(a && b && a !== b);
    for (const [reply, id, other] of [
      [one, a, b],
      [two, b, a],
    ] as const) {
      const response = await reply.text();
      assert.ok(response.includes('token-' + id));
      assert.ok(!response.includes(other));
      assert.doesNotMatch(
        response,
        /lineId|batchId|gyblos_payment|cumulativeAtomic|sellerAtomic|gyblos_execution/,
      );
      assert.ok(response.includes('managed/first'));
    }
    assert.equal((await f.balance()).availableMicros, 4_999_917);
    assert.equal((await f.balance(guest)).availableMicros, 6_999_917);
    for (const [cookie, id, other] of [
      [f.cookie, a, b],
      [guest, b, a],
    ] as const) {
      const summary = await asMap(
        await f.request(summaryPath, undefined, cookie),
      );
      assert.ok(Array.isArray(summary.recent));
      assert.deepEqual(
        summary.recent
          .filter(record)
          .map((r) => [r.id, r.costMicros, r.input, r.output]),
        [[id, 83, 25, 128]],
      );
      assert.ok(!JSON.stringify(summary).includes(other));
      assert.equal((await f.balance(cookie)).heldMicros, 0);
    }
    assert.equal((await f.post(first, input, headers)).status, 409);
    assert.equal(merchant.calls.length, 2);
    assert.equal(
      merchant.paths.filter((path) => path === MERCHANT_PATHS.APPROVE).length,
      1,
    );
    assert.deepEqual(merchant.rig.calls, ['deposit']);
    assert.equal(
      (await merchant.service().operator.closeChannel()).chargedAtomic,
      '164',
    );
    const stored = f.db.dump();
    for (const secret of [
      first,
      second,
      'token-' + a,
      'token-' + b,
      'request-canary',
      f.seller.secret,
    ])
      assert.ok(!stored.includes(secret));
  },
);

void test('a merchant terminal must correspond to the selected seller, model, line and reserved amount', async (t) => {
  for (const change of [
    { seller: 'b'.repeat(64) },
    { model: 'other' },
    { lineId: randomUUID() },
    { maximum: '200' },
    { id: 'wrong-request' },
  ]) {
    const f = await managedGateway(t, async (_account, _command, data) => {
      assert.ok(record(data));
      const sample = paidReply();
      return Response.json({
        ...sample,
        id: change.id ?? 'chatcmpl-' + String(data.requestId),
        lineId: change.lineId ?? data.requestId,
        seller: change.seller ?? data.seller,
        batchId: 'f'.repeat(32),
        model: change.model ?? sample.model,
        gyblos_payment: {
          ...sample.gyblos_payment,
          maxAtomic: change.maximum ?? sample.gyblos_payment.maxAtomic,
        },
      });
    });
    f.configure([{ ...f.seller, transport: 'https' }]);
    await f.fund();
    const key = await f.spend();
    assert.equal((await f.post(key)).status, 502);
    assert.equal((await f.balance()).heldMicros, 502000);
    assert.equal((await f.post(key)).status, 503);
  }
});
