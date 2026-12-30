import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import { managedBuyer } from '@gyblos/gateway/host';
import { grossPrices } from '@gyblos/gateway/managed-pricing';
import { BUYER_API_KEY_STORAGE } from '@gyblos/node/constants';

import { batchDeferred } from './support/batch-deferred';
import {
  managedGateway,
  merchantModel,
  paidInput,
  paidReply,
} from './support/gateway-managed';
import { options, route, seller } from './support/gateway-managed-buyer';
import { connect, type Reply } from './support/gateway-recheck';

const price = { ...merchantModel, cachedInputAtomicPerMtok: '0' };
const task = (requestId: string) => ({
  requestId,
  seller,
  model: price.model,
  prices: grossPrices(price),
  maxAtomic: '493366',
});
function evidence(lineId: string) {
  const { usage, gyblos_payment, gyblos_execution } = paidReply();
  return {
    lineId,
    seller,
    model: price.model,
    choices: [{ finish_reason: 'stop' }],
    usage: { ...usage, prompt_tokens_details: { cached_tokens: 5 } },
    gyblos_execution,
    gyblos_payment: {
      ...gyblos_payment,
      expectedAtomic: '148',
      maxAtomic: '200',
      session: { ...gyblos_payment.session, approvedAtomic: '148' },
    },
  };
}
async function pending(t: TestContext, model: typeof merchantModel = price) {
  const f = await managedGateway(t, async () =>
    Response.json({}, { status: 502 }),
  );
  f.configure([{ ...f.seller, models: [model] }]);
  await f.fund();
  const result = await f.post(await f.spend());
  assert.equal(result.status, 502);
  const id = result.headers.get('x-request-id');
  assert.ok(id);
  const due = () =>
    f.db.raw
      .prepare('UPDATE managed_calls SET review=0,checked=NULL WHERE id=?')
      .run(id);
  return { f, id, due };
}
void test('concurrent native recovery reads the original quote and captures discounted usage once without replay', async (t) => {
  const { f, id, due } = await pending(t);
  const bridge = connect(f, () => ({ status: 200, data: evidence(id) }));
  await bridge.run();
  assert.equal(bridge.calls.length, 0);
  due();
  f.configure([
    {
      ...f.seller,
      models: [
        { ...merchantModel, alias: 'changed', inputAtomicPerMtok: '100' },
      ],
    },
  ]);
  await Promise.all([bridge.run(), bridge.run()]);
  await bridge.run();
  assert.deepEqual(bridge.calls, [
    { account: 'managed-' + seller, command: 'receipt', body: task(id) },
  ]);
  assert.equal(f.calls.length, 1);
  assert.equal((await f.balance()).availableMicros, 4_999_850);
  assert.equal((await f.balance()).heldMicros, 0);
  assert.equal(
    (await f.entries()).filter((row) => row.kind === 'capture').length,
    1,
  );
  const row = f.db.raw
    .prepare(
      'SELECT m.cost,m.approved,m.batch_id,m.cached_input,r.cached_input AS measured,r.status FROM managed_calls m JOIN requests r USING(id) WHERE m.id=?',
    )
    .get(id);
  assert.deepEqual(
    { ...row },
    {
      cost: 150,
      approved: '148',
      batch_id: null,
      cached_input: 5,
      measured: 5,
      status: 'error',
    },
  );
});

void test('native recovery preserves measured input without a negotiated cache price', async (t) => {
  const { f, id, due } = await pending(t, merchantModel);
  due();
  const bridge = connect(f, () => ({
    status: 200,
    data: { ...evidence(id), gyblos_payment: paidReply().gyblos_payment },
  }));
  await bridge.run();
  assert.deepEqual(bridge.calls[0]?.body, {
    ...task(id),
    prices: grossPrices(merchantModel),
  });
  assert.equal((await f.balance()).availableMicros, 4_999_800);
  const row = f.db.raw
    .prepare(
      'SELECT cached_input,cached_input_rate FROM managed_calls WHERE id=?',
    )
    .get(id);
  assert.deepEqual({ ...row }, { cached_input: 5, cached_input_rate: null });
});

void test(
  'G02 native admission protects an undelivered approval across aliases and out-of-order captures',
  { timeout: 30000 },
  async (t) => {
    const first = batchDeferred<void>();
    const finish = batchDeferred<void>();
    t.after(() => finish.resolve());
    let calls = 0;
    const f = await managedGateway(t, async () => {
      calls++;
      if (calls === 1) {
        first.resolve();
        await finish.promise;
      } else if (calls === 2) return Response.json({}, { status: 502 });
      else if (calls === 3)
        return Response.json(
          { error: { gyblos_never_sent: true } },
          { status: 429 },
        );
      return Response.json(paidReply());
    });
    f.configure([
      {
        ...f.seller,
        transport: 'native',
        capacity: 3,
        models: [merchantModel, { ...merchantModel, alias: 'same-seller' }],
      },
      f.other,
    ]);
    await f.fund();
    const key = await f.spend();
    const other = await f.spend();
    const earlier = f.post(key);
    await first.promise;
    const headers = { 'idempotency-key': 'lost-delivery' };
    const missing = await f.post(key, paidInput, headers);
    assert.equal(missing.status, 502);
    const id = missing.headers.get('x-request-id');
    assert.ok(id);
    f.db.raw
      .prepare('UPDATE managed_calls SET review=? WHERE id=?')
      .run(Date.now() + 225000, id);
    finish.resolve();
    assert.equal((await earlier).status, 200);
    assert.equal((await f.post(key)).status, 429);
    const healthy = { ...paidInput, model: 'managed/second' };
    assert.equal((await f.post(key, healthy)).status, 200);
    const alias = { ...paidInput, model: 'managed/same-seller' };
    const horizon = BUYER_API_KEY_STORAGE.MAX_RECEIPTS;
    const before = calls;
    for (let i = 2; i < horizon - 1; i++)
      assert.equal((await f.post(i % 2 ? key : other, alias)).status, 200);
    const race = await Promise.all([f.post(key), f.post(other, alias)]);
    assert.deepEqual(race.map((r) => r.status).sort(), [200, 429]);
    assert.equal(calls - before, horizon - 2);
    assert.equal((await f.balance()).heldMicros, 502000);
    assert.equal((await f.post(key, healthy)).status, 200);
    assert.equal((await f.post(key)).status, 429);
    f.db.raw.prepare('UPDATE managed_calls SET review=0 WHERE id=?').run(id);
    const bridge = connect(f, () => ({
      status: 200,
      data: { ...evidence(id), gyblos_payment: paidReply().gyblos_payment },
    }));
    await Promise.all([bridge.run(), bridge.run()]);
    await bridge.run();
    assert.equal(bridge.calls.length, 1);
    assert.equal((await f.balance()).heldMicros, 0);
    const duplicate = await f.post(key, paidInput, headers);
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.headers.get('x-request-id'), id);
    assert.equal((await f.post(key)).status, 200);
    assert.equal(calls - before, horizon);
    assert.equal(
      f.db.raw
        .prepare(
          "SELECT count(*) AS n FROM credit_ledger WHERE ref=? AND kind='capture'",
        )
        .get(id)?.n,
      1,
    );
  },
);
void test('native recovery refuses a continuation for another seller and an impossible zero reservation', async (t) => {
  const { f, id, due } = await pending(t);
  const valid = evidence(id);
  const payment = valid.gyblos_payment;
  const session = payment.session;
  for (const data of [
    {
      ...valid,
      gyblos_payment: {
        ...payment,
        session: {
          ...session,
          continuation: {
            depositAtomic: session.depositAtomic,
            sellerNodeId: 'c'.repeat(64),
          },
        },
      },
    },
    {
      ...valid,
      usage: { prompt_tokens: 10, completion_tokens: 0, total_tokens: 10 },
      gyblos_payment: {
        ...payment,
        maxAtomic: '0',
        expectedAtomic: '0',
        session: { ...session, approvedAtomic: '0' },
      },
    },
  ]) {
    due();
    const bridge = connect(f, () => ({ status: 200, data }));
    await bridge.run();
    assert.equal(bridge.calls.length, 1);
    assert.equal((await f.balance()).heldMicros, 502000);
  }
});
void test('native recovery keeps the hold for missing, ambiguous or unrelated evidence', async (t) => {
  const { f, id, due } = await pending(t);
  const valid = evidence(id);
  const bad: (Reply | null)[] = [
    null,
    { status: 422, data: { lineId: id, error: { gyblos_never_sent: true } } },
    { status: 503, data: valid },
    ...[
      { lineId: crypto.randomUUID() },
      { seller: 'b'.repeat(64) },
      { model: 'unrelated' },
      { batchId: 'a'.repeat(32) },
      {
        usage: { ...valid.usage, prompt_tokens_details: { cached_tokens: 7 } },
      },
      { gyblos_payment: { ...valid.gyblos_payment, maxAtomic: '493367' } },
      { gyblos_payment: { ...valid.gyblos_payment, recorded: false } },
    ].map((patch) => ({ status: 200, data: { ...valid, ...patch } })),
  ];
  for (const reply of bad) {
    due();
    const bridge = connect(f, () => reply);
    await bridge.run();
    assert.equal(bridge.calls.length, 1);
    assert.equal((await f.balance()).heldMicros, 502000);
  }
  assert.equal(f.calls.length, 1);
  assert.ok(
    !(await f.entries()).some(
      (row) => row.kind === 'capture' || row.kind === 'release',
    ),
  );
});

const settings = () => ({
  ...options(),
  GATEWAY_MANAGED_MODELS: JSON.stringify([price.model]),
});
void test('native receipt lookup sends only the original binding on an authenticated GET', async () => {
  const id = crypto.randomUUID();
  const config = settings();
  const requests: Request[] = [];
  const service = managedBuyer(config, async (req) => {
    requests.push(req);
    return Response.json(evidence(id), {
      headers: { 'x-request-id': id, 'gyblos-managed-seller': seller },
    });
  });
  const result = await service.run(
    'receipt',
    task(id),
    new AbortController().signal,
  );
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), evidence(id));
  assert.equal(requests.length, 1);
  const req = requests[0];
  assert.ok(req);
  assert.equal(req.method, 'GET');
  assert.equal(req.redirect, 'error');
  assert.equal(new URL(req.url).pathname, route);
  assert.equal(req.body, null);
  assert.equal(
    req.headers.get('authorization'),
    'Bearer ' + config.GATEWAY_MANAGED_BUYER_KEY,
  );
  assert.equal(req.headers.get('x-request-id'), id);
  assert.equal(req.headers.get('gyblos-managed-receipt'), '1');
  assert.equal(req.headers.get('gyblos-managed-seller'), seller);
  assert.equal(req.headers.get('gyblos-managed-model'), price.model);
  assert.equal(
    req.headers.get('gyblos-managed-max-atomic'),
    task(id).maxAtomic,
  );
  assert.equal(
    req.headers.get('gyblos-managed-input-per-mtok'),
    task(id).prices.inputAtomicPerMtok,
  );
  assert.equal(req.headers.get('gyblos-managed-cached-input-per-mtok'), '0');
  assert.equal(
    req.headers.get('gyblos-managed-output-per-mtok'),
    task(id).prices.outputAtomicPerMtok,
  );
});

void test('native receipt lookup rejects wrong bindings and never discloses unrelated payloads', async () => {
  const id = crypto.randomUUID();
  const input = task(id);
  const signal = new AbortController().signal;
  const valid = evidence(id);
  const headers = { 'x-request-id': id, 'gyblos-managed-seller': seller };
  const replies = [
    Response.json(valid, {
      headers: { ...headers, 'x-request-id': crypto.randomUUID() },
    }),
    Response.json(valid, {
      headers: { ...headers, 'gyblos-managed-seller': 'b'.repeat(64) },
    }),
    Response.json(valid, { headers, status: 422 }),
    new Response(null, { headers, status: 204 }),
    Response.json({ ...valid, lineId: crypto.randomUUID() }, { headers }),
    Response.json(
      {
        ...valid,
        choices: [{ finish_reason: 'stop', message: 'private-canary' }],
      },
      { headers },
    ),
    Response.json(
      { ...valid, usage: { ...valid.usage, secret: 'private-canary' } },
      { headers },
    ),
  ];
  let calls = 0;
  const service = managedBuyer(settings(), async () => {
    const reply = replies[calls++];
    if (!reply) throw Error('offline');
    return reply;
  });
  for (const patch of [
    { seller: 'b'.repeat(64) },
    { model: 'other' },
    { requestId: 'none' },
    { maxAtomic: '0' },
    { chat: {} },
  ]) {
    const result = await service.run('receipt', { ...input, ...patch }, signal);
    assert.ok(!result.ok);
  }
  assert.equal(calls, 0);
  for (let i = 0; i <= replies.length; i++) {
    const response = await service.run('receipt', input, signal);
    assert.ok(!response.ok);
    const body: unknown = await response.json();
    assert.ok(record(body));
    assert.deepEqual(body, {});
  }
  assert.equal(calls, replies.length + 1);
});
