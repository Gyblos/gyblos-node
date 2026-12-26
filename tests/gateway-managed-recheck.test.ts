import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { parseJson, record } from '@gyblos/gateway/contract';
import worker from '@gyblos/gateway/worker';

import { order, topupPath } from './support/gateway-credits';
import {
  listing,
  managedGateway,
  merchantModel,
  paidInput,
  paidReply,
} from './support/gateway-managed';

type Gateway = Awaited<ReturnType<typeof managedGateway>>;
const sweep = '*/2 * * * *';
const hourly = '17 * * * *';
function receipt(lineId: string, seller: string) {
  const { usage, gyblos_execution, gyblos_payment } = paidReply();
  return {
    id: 'chatcmpl-' + lineId,
    model: merchantModel.model,
    choices: [{ finish_reason: 'stop' }],
    usage,
    gyblos_execution,
    gyblos_payment,
    seller,
    lineId,
    batchId: 'a'.repeat(32),
  };
}
const unsent = (lineId: string) => ({
  lineId,
  error: { gyblos_never_sent: true },
});
type Reply = { status: number; data: unknown };
function connect(
  f: Gateway,
  reply: (lineId: string, seller: string) => Reply | null,
) {
  const calls: { account: string; command: unknown; body: unknown }[] = [];
  let active = 0;
  let peak = 0;
  const getByName = (account: string) => ({
    fetch: async () => {
      const socket = new EventTarget();
      const message = (body: unknown) =>
        socket.dispatchEvent(
          new MessageEvent('message', { data: JSON.stringify(body) }),
        );
      const send = (raw: string) => {
        const item = parseJson(raw);
        assert.ok(record(item) && record(item.body));
        const { requestId, seller } = item.body;
        assert.ok(typeof requestId === 'string' && typeof seller === 'string');
        calls.push({ account, command: item.command, body: item.body });
        const response = reply(requestId, seller);
        if (response === null) throw Error('offline');
        active++;
        peak = Math.max(peak, active);
        void setImmediate().then(() => {
          active--;
          message({
            type: 'head',
            id: item.id,
            status: response.status,
            sse: false,
          });
          message({
            type: 'chunk',
            id: item.id,
            data: JSON.stringify(response.data),
          });
          message({ type: 'end', id: item.id });
        });
      };
      Object.assign(socket, { send, close: () => {}, accept: () => {} });
      return Object.defineProperty(new Response(null), 'webSocket', {
        value: socket,
      });
    },
  });
  const run = (cron = sweep) =>
    worker.scheduled(
      { cron },
      {
        ...f.env,
        HOSTS: { getByName },
        ASSETS: { fetch: async () => assert.fail('asset') },
        LOGIN_LIMITER: { limit: async () => assert.fail('rate limit') },
      },
    );
  return { calls, run, peak: () => peak };
}
function due(f: Gateway, id: string) {
  f.db.raw
    .prepare('UPDATE managed_calls SET review=0,checked=NULL WHERE id=?')
    .run(id);
}
async function pending(t: TestContext, cents = 500) {
  const f = await managedGateway(t, async () =>
    Response.json({}, { status: 502 }),
  );
  const primary = { ...f.seller, transport: 'https' };
  f.configure([primary, f.other]);
  await f.fund(cents);
  const key = await f.spend();
  const ask = async (alias = 'first') => {
    const result = await f.post(key, {
      ...paidInput,
      model: 'managed/' + alias,
    });
    assert.equal(result.status, 502);
    const id = result.headers.get('x-request-id');
    assert.ok(id);
    return id;
  };
  const id = await ask();
  return { f, id, primary, key, ask };
}
void test('a receipt sweep uses original prices, attributes a single charge and keeps the interrupted delivery outcome', async (t) => {
  const { f, id, primary } = await pending(t);
  const bridge = connect(f, (lineId, seller) => ({
    status: 200,
    data: receipt(lineId, seller),
  }));
  await bridge.run();
  assert.equal(bridge.calls.length, 0);
  due(f, id);
  f.configure([
    {
      ...primary,
      models: [
        {
          ...merchantModel,
          alias: 'updated',
          model: 'an-unrelated-model',
          outputAtomicPerMtok: '99000000',
          maxOutputTokens: 2,
        },
      ],
    },
  ]);
  await bridge.run(hourly);
  assert.equal(bridge.calls.length, 0);
  await Promise.all([bridge.run(), bridge.run()]);
  await bridge.run();
  assert.deepEqual(bridge.calls, [
    {
      account: 'managed-' + primary.seller,
      command: 'receipt',
      body: { requestId: id, seller: primary.seller },
    },
  ]);
  assert.equal(f.calls.length, 1);
  assert.equal((await f.balance()).availableMicros, 4_999_800);
  assert.equal((await f.balance()).heldMicros, 0);
  assert.equal(
    (await f.entries()).filter((row) => row.kind === 'capture').length,
    1,
  );
  const { recent } = await f.summary();
  assert.ok(Array.isArray(recent));
  const row = recent.filter(record).find((item) => item.id === id);
  assert.equal(row?.costMicros, 200);
  assert.equal(row?.status, 'error');
  assert.equal(row?.code, 502);
  assert.equal(row?.input, 10);
  assert.equal(row?.output, 5);
  const proof = f.db.raw
    .prepare(
      'SELECT batch_id,approved,cumulative,deposit FROM managed_calls WHERE id=?',
    )
    .get(id);
  assert.deepEqual(
    { ...proof },
    {
      batch_id: 'a'.repeat(32),
      approved: '197',
      cumulative: '197',
      deposit: '1000000',
    },
  );
});

void test('only a matching explicit never-sent receipt releases a hold, independently of telemetry retention', async (t) => {
  const { f, id, primary } = await pending(t);
  f.db.raw.prepare('DELETE FROM requests WHERE id=?').run(id);
  const valid = receipt(id, primary.seller);
  const bad: (Reply | null)[] = [
    null,
    { status: 503, data: unsent(id) },
    { status: 200, data: unsent(id) },
    { status: 422, data: unsent(crypto.randomUUID()) },
    { status: 422, data: { error: { gyblos_never_sent: true } } },
    { status: 422, data: { lineId: id, error: { gyblos_uncharged: true } } },
    { status: 422, data: { ...valid, ...unsent(id) } },
    {
      status: 422,
      data: {
        lineId: id,
        error: { code: 'payment_pending_review', gyblos_never_sent: true },
      },
    },
    {
      status: 422,
      data: { lineId: id, error: { gyblos_never_sent: true, extra: true } },
    },
    { status: 200, data: { ...valid, lineId: crypto.randomUUID() } },
    { status: 200, data: { ...valid, seller: 'c'.repeat(64) } },
    { status: 200, data: { ...valid, batchId: 'unverified' } },
    { status: 200, data: { ...valid, model: 'other-model' } },
    { status: 200, data: { ...valid, model: undefined } },
    { status: 200, data: { ...valid, id: 'chatcmpl-' + crypto.randomUUID() } },
    { status: 200, data: { ...valid, id: undefined } },
    {
      status: 200,
      data: {
        ...valid,
        gyblos_payment: { ...valid.gyblos_payment, maxAtomic: '200' },
      },
    },
    {
      status: 200,
      data: {
        ...valid,
        gyblos_payment: { ...valid.gyblos_payment, maxAtomic: '493367' },
      },
    },
    {
      status: 200,
      data: {
        ...valid,
        gyblos_payment: { ...valid.gyblos_payment, expectedAtomic: '199' },
      },
    },
    {
      status: 200,
      data: {
        ...valid,
        usage: { prompt_tokens: 10, completion_tokens: 101, total_tokens: 111 },
      },
    },
  ];
  for (const body of bad) {
    due(f, id);
    const bridge = connect(f, () => body);
    await bridge.run();
    assert.equal(bridge.calls.length, 1);
    assert.equal((await f.balance()).heldMicros, 502000);
  }
  due(f, id);
  const bridge = connect(f, () => ({ status: 422, data: unsent(id) }));
  await bridge.run();
  await bridge.run();
  assert.equal((await f.balance()).heldMicros, 0);
  assert.equal((await f.balance()).availableMicros, 5_000_000);
  assert.equal(
    (await f.entries()).filter((row) => row.kind === 'release').length,
    1,
  );
  assert.equal(f.calls.length, 1);
});

void test('an unsent receipt closes a stale running metric without inventing usage or a successful delivery', async (t) => {
  const { f, id } = await pending(t);
  due(f, id);
  f.db.raw
    .prepare('UPDATE requests SET status=?,code=NULL WHERE id=?')
    .run('running', id);
  const bridge = connect(f, () => ({
    status: 422,
    data: {
      lineId: id,
      error: { code: 'buyer_unavailable', gyblos_never_sent: true },
    },
  }));
  await bridge.run();
  const { recent } = await f.summary();
  assert.ok(Array.isArray(recent));
  const row = recent.filter(record).find((item) => item.id === id);
  assert.equal(row?.status, 'interrupted');
  assert.equal(row?.code, null);
  assert.equal(row?.input, null);
  assert.equal(row?.output, null);
  assert.equal(row?.costMicros, 0);
  assert.equal(row?.heldMicros, 0);
});

void test('receipts never consult native, disconnected, disabled, misattributed or unbacked requests', async (t) => {
  const { f, id, primary, key, ask } = await pending(t);
  const native = await ask('second');
  const guest = await f.session('guest');
  due(f, id);
  due(f, native);
  const bridge = connect(f, (lineId, seller) => ({
    status: 200,
    data: receipt(lineId, seller),
  }));
  Object.assign(f.env, { CREDITS_ENABLED: '0' });
  await bridge.run();
  Object.assign(f.env, { CREDITS_ENABLED: '1' });
  f.configure([f.other]);
  await bridge.run();
  f.configure([{ ...primary, transport: 'native' }, f.other]);
  await bridge.run();
  f.configure([primary, f.other]);
  const owner = f.db.raw
    .prepare('SELECT owner FROM managed_calls WHERE id=?')
    .get(id)?.owner;
  const other = f.db.raw
    .prepare('SELECT id FROM user WHERE name=?')
    .get('8')?.id;
  assert.ok(typeof owner === 'string' && typeof other === 'string');
  const change = f.db.raw.prepare(
    'UPDATE managed_calls SET owner=?,review=0 WHERE id=?',
  );
  change.run(other, id);
  await bridge.run();
  change.run(owner, id);
  f.db.raw
    .prepare('UPDATE managed_calls SET ceiling=ceiling-1 WHERE id=?')
    .run(id);
  await bridge.run();
  assert.deepEqual(bridge.calls, []);
  assert.equal((await f.balance(guest)).availableMicros, 0);
  assert.equal((await f.balance()).heldMicros, 1_004_000);
  assert.equal((await f.post(key)).status, 503);
  assert.equal(f.calls.length, 2);
});

void test('receipt failures rotate without unblocking the seller or starving later pending requests', async (t) => {
  const { f, id, primary, ask, key } = await pending(t, 1000);
  const others = Array.from({ length: 12 }, (_, i) => ({
    ...listing('queue' + i, (i + 1).toString(16).padStart(64, '0')),
    transport: 'https',
  }));
  f.configure([primary, ...others]);
  due(f, id);
  for (const offer of others) {
    const alias = offer.models[0]?.alias;
    assert.ok(alias);
    const request = await ask(alias);
    due(f, request);
  }
  const offline = connect(f, (lineId) => ({ status: 503, data: { lineId } }));
  await offline.run();
  assert.equal(offline.calls.length, 12);
  const observed = f.db.raw
    .prepare(
      'SELECT max(review) AS review, count(checked) AS checked FROM managed_calls',
    )
    .get();
  assert.equal(observed?.review, 0);
  assert.equal(observed?.checked, 12);
  assert.ok(offline.peak() > 0 && offline.peak() <= 4);
  assert.equal((await f.post(key)).status, 503);
  const last = connect(f, (lineId, seller) => ({
    status: 200,
    data: receipt(lineId, seller),
  }));
  await last.run();
  assert.equal(last.calls.length, 1);
  assert.ok(
    !offline.calls.some(
      (call) =>
        record(call.body) &&
        record(last.calls[0]?.body) &&
        call.body.requestId === last.calls[0]?.body.requestId,
    ),
  );
  assert.equal(
    (await f.entries()).filter((row) => row.kind === 'capture').length,
    1,
  );
});

void test('the two-minute receipt trigger leaves hourly top-ups and cleanup on their original schedule', async (t) => {
  const f = await managedGateway(t);
  const requests = t.mock.method(globalThis, 'fetch', async () =>
    Response.json(f.checkout),
  );
  assert.equal((await f.request(topupPath, order(), f.cookie)).status, 200);
  const bridge = connect(f, () => null);
  await bridge.run();
  assert.equal(requests.mock.callCount(), 0);
  await bridge.run(hourly);
  assert.equal(requests.mock.callCount(), 1);
  const template = readFileSync(
    new URL('../apps/gateway/wrangler.jsonc', import.meta.url),
    'utf8',
  );
  assert.ok(template.includes('"' + sweep + '"'));
  assert.ok(template.includes('"' + hourly + '"'));
});
void test('billed tokens survive a lost metrics write without turning a failed delivery into success', async (t) => {
  const { f, id } = await pending(t);
  due(f, id);
  const bridge = connect(f, (lineId, seller) => ({
    status: 200,
    data: receipt(lineId, seller),
  }));
  await bridge.run();
  assert.equal((await f.balance()).heldMicros, 0);
  f.db.raw
    .prepare('UPDATE requests SET input=NULL,output=NULL WHERE id=?')
    .run(id);
  const { recent, days, byModel, byKey } = await f.summary();
  for (const group of [recent, days, byModel, byKey]) {
    assert.ok(Array.isArray(group));
    const row = group.filter(record)[0];
    assert.equal(row?.input, 10);
    assert.equal(row?.output, 5);
    if (group === recent) assert.equal(row?.status, 'error');
    else {
      assert.equal(row?.metered, 1);
      assert.equal(row?.success, 0);
    }
  }
  assert.equal(
    (await f.entries()).filter((row) => row.kind === 'capture').length,
    1,
  );
});
