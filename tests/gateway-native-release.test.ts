import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test, type TestContext } from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { MAINNET, MAINNET_USDC } from '@gyblos/config/network';
import { managedBuyer } from '@gyblos/gateway/host';
import { grossPrices } from '@gyblos/gateway/managed-pricing';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { BUYER_API_KEY_STORAGE } from '@gyblos/node/constants';

import { batchDeferred } from './support/batch-deferred';
import { OPERATOR_TOKEN } from './support/buyer-http-auth';
import { asMap } from './support/gateway';
import {
  chatPath,
  managedGateway,
  merchantModel,
  paidInput,
} from './support/gateway-managed';
import { ask, fixture, options, seller } from './support/gateway-managed-buyer';
import { connect } from './support/gateway-recheck';

const model = merchantModel.model;
const prices = grossPrices(merchantModel);
const lookup = (requestId: string) => ({
  requestId,
  seller,
  model,
  prices,
  maxAtomic: '493366',
});
function expected(requestId: string) {
  const { requestId: lineId, ...binding } = lookup(requestId);
  return { ...binding, lineId, error: { gyblos_uncharged: true } };
}

async function delegated(t: TestContext) {
  const scope = { network: MAINNET, mint: MAINNET_USDC, payer: '1'.repeat(32) };
  let saved: string | undefined;
  const files = {
    read: async () => saved,
    write: async (value: string) => {
      saved = value;
    },
  };
  const setup = async () => {
    const keys = await createBuyerApiKeys({ files, scope });
    t.after(() => keys.close());
    return keys;
  };
  const keys = await setup();
  const key = await keys.create('synthetic', '1000000');
  const controller = new AbortController();
  const done = batchDeferred<void>();
  let starts = 0;
  const run: Parameters<typeof startFreeBuyerHttp>[0] = async (
    _input,
    signal,
    _emit,
    _route,
    permission,
  ) => {
    assert.ok(permission);
    starts++;
    const request = {
      requestId: randomUUID(),
      maxAtomic: '100',
      sellerNodeId: seller,
    };
    const executionDigest = 'e'.repeat(64);
    await permission.reserve({ ...request, requestDigest: 'd'.repeat(64) });
    await permission.bindExecution(request.requestId, executionDigest);
    const cancelled = once(signal, 'abort', { signal: t.signal });
    controller.abort();
    await cancelled;
    await permission.releaseUnsent({
      ...request,
      keyId: key.id,
      executionDigest,
    });
    done.resolve();
    throw Error('cancelled');
  };
  async function host(apiKeys: typeof keys) {
    const server = await startFreeBuyerHttp(
      run,
      {
        selection: { modelId: model, variant: null, quantization: null },
        maxTokens: 128,
        paidAnswers: true,
        pinnedNodeId: seller,
      },
      {
        port: 0,
        token: OPERATOR_TOKEN,
        apiKeys,
        desktopPolicy: {
          ...scope,
          maxAtomic: '500000',
          depositAtomic: '1000000',
          lifetimeMs: 600000,
        },
      },
    );
    t.after(() => server.close());
    const connector = managedBuyer(
      {
        ...options(),
        GATEWAY_MANAGED_MODELS: JSON.stringify([model]),
        GATEWAY_MANAGED_BUYER_PORT: new URL(server.url).port,
        GATEWAY_MANAGED_BUYER_KEY: key.secret,
      },
      (request) =>
        fetch(
          request.method === 'POST'
            ? new Request(request, { signal: controller.signal })
            : request,
        ),
    );
    return { connector, server };
  }
  const first = await host(keys);
  const restart = async () => {
    await first.server.close();
    await keys.close();
    const restored = await setup();
    const balance = (await restored.snapshot()).keys[0]!;
    assert.equal(balance.reservedAtomic, '0');
    assert.equal(balance.spentAtomic, '0');
    return (await host(restored)).connector;
  };
  return {
    ...first,
    controller,
    done,
    restart,
    starts: () => starts,
    saved: () => saved,
  };
}

void test(
  'a native request cut from its buyer recovers only its execution-bound zero after buyer restart',
  { timeout: 15000 },
  async (t) => {
    const buyer = await delegated(t);
    const f = await managedGateway(t, async (_account, cmd, data, signal) =>
      buyer.connector.run(cmd, data, signal),
    );
    await f.fund();
    const secret = await f.spend();
    const replay = { 'idempotency-key': 'cancelled-proof' };
    const response = await f.app.request(
      f.env.API_ORIGIN + chatPath,
      {
        method: 'POST',
        headers: {
          ...replay,
          authorization: 'Bearer ' + secret,
          'content-type': 'application/json',
        },
        body: JSON.stringify(paidInput),
      },
      f.env,
    );
    assert.equal(response.ok, false);
    const id = response.headers.get('x-request-id');
    assert.ok(id);
    assert.equal(buyer.starts(), 1);
    await buyer.done.promise;
    assert.equal((await f.balance()).heldMicros, 502000);
    assert.equal((await f.post(secret)).status, 503);
    const restarted = await buyer.restart();
    for (const edit of [
      { requestId: randomUUID() },
      { model: 'other' },
      { seller: 'b'.repeat(64) },
      { maxAtomic: '493365' },
      { prices: { ...prices, inputAtomicPerMtok: '1' } },
      { prices: { ...prices, outputAtomicPerMtok: '1' } },
      { prices: { ...prices, cachedInputAtomicPerMtok: '0' } },
    ]) {
      const unknown = await restarted.run(
        'receipt',
        { ...lookup(id), ...edit },
        t.signal,
      );
      assert.equal(unknown.status, 503);
      assert.deepEqual(await asMap(unknown), {});
    }
    const proof = await restarted.run('receipt', lookup(id), t.signal);
    assert.equal(proof.status, 422);
    const data = await asMap(proof);
    assert.deepEqual(data, expected(id));
    assert.doesNotMatch(buyer.saved() ?? '', /request-canary|gyb_/);
    const sweep = connect(f, () => ({ status: proof.status, data }));
    await sweep.run();
    assert.equal(sweep.calls.length, 0);
    f.db.raw.prepare('UPDATE managed_calls SET review=0 WHERE id=?').run(id);
    await Promise.all([sweep.run(), sweep.run()]);
    await sweep.run();
    assert.equal(sweep.calls.length, 1);
    assert.deepEqual(sweep.calls[0]?.body, lookup(id));
    assert.equal((await f.balance()).heldMicros, 0);
    assert.equal((await f.balance()).availableMicros, 5000000);
    assert.deepEqual(
      (await f.entries()).map((entry) => entry.kind),
      ['release', 'hold', 'topup'],
    );
    const activity = f.db.raw
      .prepare(
        'SELECT r.status,m.cost,m.approved,m.cumulative FROM requests r JOIN managed_calls m USING(id) WHERE r.id=?',
      )
      .get(id);
    assert.equal(activity?.status, 'error');
    assert.equal(activity?.cost, 0);
    assert.equal(activity?.approved, null);
    assert.equal(activity?.cumulative, null);
    const retry = await f.post(secret, paidInput, replay);
    assert.equal(retry.status, 409);
    assert.equal(retry.headers.get('x-request-id'), id);
    assert.equal(buyer.starts(), 1);
    assert.equal(f.calls.length, 1);
  },
);

void test(
  'native receipt retention counts later releases independently of captures',
  { timeout: 30000 },
  async (t) => {
    let calls = 0;
    const f = await managedGateway(t, async () =>
      ++calls === 1
        ? Response.json({}, { status: 502 })
        : Response.json({ error: { gyblos_uncharged: true } }, { status: 422 }),
    );
    f.configure([{ ...f.seller, transport: 'native', capacity: 2 }]);
    await f.fund();
    const keys = [await f.spend(), await f.spend()];
    const pending = await f.post(keys[0]!);
    const id = pending.headers.get('x-request-id');
    assert.ok(id);
    const review = f.db.raw.prepare(
      'UPDATE managed_calls SET review=? WHERE id=?',
    );
    review.run(Date.now() + 225000, id);
    for (let i = 1; i < BUYER_API_KEY_STORAGE.MAX_RECEIPTS; i++)
      assert.equal((await f.post(keys[i % 2]!)).status, 422);
    assert.equal((await f.post(keys[0]!)).status, 429);
    assert.equal(calls, BUYER_API_KEY_STORAGE.MAX_RECEIPTS);
    review.run(0, id);
    await connect(f, () => ({ status: 422, data: expected(id) })).run();
    assert.equal((await f.balance()).heldMicros, 0);
    assert.equal((await f.post(keys[0]!)).status, 422);
  },
);

void test('the native host and Worker refuse ambiguous zero proofs and unknown outcomes', async (t) => {
  const f = await managedGateway(t, async () =>
    Response.json({}, { status: 503 }),
  );
  await f.fund();
  const id = (await f.post(await f.spend())).headers.get('x-request-id');
  assert.ok(id);
  const valid = expected(id);
  const headers = { 'x-request-id': id, 'gyblos-managed-seller': seller };
  const config = {
    ...options(),
    GATEWAY_MANAGED_MODELS: JSON.stringify([model]),
  };
  for (const reply of [
    { status: 503, data: valid },
    { status: 200, data: valid },
    { status: 422, data: { lineId: id, error: valid.error } },
    ...[
      { lineId: randomUUID() },
      { seller: 'b'.repeat(64) },
      { model: 'other' },
      { maxAtomic: '493365' },
      { prices: { ...prices, inputAtomicPerMtok: '1' } },
      { prices: { ...prices, outputAtomicPerMtok: '1' } },
      { prices: { ...prices, cachedInputAtomicPerMtok: '0' } },
      { error: { gyblos_never_sent: true } },
      { error: { gyblos_uncharged: false } },
      { error: { ...valid.error, message: 'private-canary' } },
      { gyblos_payment: { recorded: true } },
    ].map((edit) => ({ status: 422, data: { ...valid, ...edit } })),
  ]) {
    const service = managedBuyer(config, async () =>
      Response.json(reply.data, { status: reply.status, headers }),
    );
    const rejected = await service.run('receipt', lookup(id), t.signal);
    assert.equal(rejected.status, 503);
    assert.deepEqual(await asMap(rejected), {});
    f.db.raw
      .prepare('UPDATE managed_calls SET review=0,checked=NULL WHERE id=?')
      .run(id);
    const bridge = connect(f, () => reply);
    await bridge.run();
    assert.equal(bridge.calls.length, 1);
    assert.equal((await f.balance()).heldMicros, 502000);
  }
  for (const edit of [
    { 'x-request-id': randomUUID() },
    { 'gyblos-managed-seller': 'b'.repeat(64) },
  ]) {
    const service = managedBuyer(config, async () =>
      Response.json(valid, { status: 422, headers: { ...headers, ...edit } }),
    );
    const rejected = await service.run('receipt', lookup(id), t.signal);
    assert.equal(rejected.status, 503);
    assert.deepEqual(await asMap(rejected), {});
  }
  assert.deepEqual(
    (await f.entries()).map((entry) => entry.kind),
    ['hold', 'topup'],
  );
  assert.equal(f.calls.length, 1);
});

void test('two overlapping calls with one request ID never leave proof of no charge', async (t) => {
  const f = await fixture(t);
  const hold = batchDeferred<void>();
  let first = true;
  const service = managedBuyer(f.settingsHost, async (request) => {
    if (!first) return fetch(request);
    first = false;
    await hold.promise;
    return new Response(null, { status: 503 });
  });
  const { chat, ...line } = ask();
  const early = service.run('chat', { ...line, chat }, t.signal);
  const paid = await service.run('chat', { ...line, chat }, t.signal);
  assert.equal(paid.status, 200);
  await paid.text();
  hold.resolve();
  assert.equal((await early).status, 503);
  const lookup = { ...line, model: chat.model };
  assert.equal((await service.run('receipt', lookup, t.signal)).status, 200);
});
