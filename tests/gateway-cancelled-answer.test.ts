import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import { managedBuyer, receiver } from '@gyblos/gateway/host';

import { batchDeferred } from './support/batch-deferred';
import { asMap } from './support/gateway';
import {
  chatPath,
  guestAccount,
  listing,
  managedGateway,
  merchantModel,
  paidInput,
  paidReply,
} from './support/gateway-managed';
import { ask, fixture } from './support/gateway-managed-buyer';
import { merchantFlow } from './support/gateway-merchant-flow';
import { connect } from './support/gateway-recheck';

const first = 'data: {"choices":[{"delta":{"content":"kept"}}]}\n\n';

async function cancelled(t: TestContext, ready: () => boolean, text = first) {
  const tasks: Promise<unknown>[] = [];
  const lookups: unknown[] = [];
  const f = await managedGateway(
    t,
    async (_account, command, body) => {
      if (command !== 'receipt')
        return record(body) && record(body.chat) && body.chat.stream
          ? new Response(
              new ReadableStream({
                start: (out) => out.enqueue(new TextEncoder().encode(text)),
              }),
              { headers: { 'content-type': 'text/event-stream' } },
            )
          : Response.json(paidReply());
      lookups.push(body);
      assert.ok(record(body));
      if (!ready()) return Response.json({}, { status: 503 });
      const { usage, gyblos_execution, gyblos_payment } = paidReply();
      return Response.json({
        lineId: body.requestId,
        seller: body.seller,
        model: merchantModel.model,
        choices: [{ finish_reason: 'stop' }],
        usage,
        gyblos_execution,
        gyblos_payment,
      });
    },
    undefined,
    (task) => void tasks.push(task),
  );
  f.configure([{ ...f.seller, transport: 'native', capacity: 4 }]);
  await f.fund();
  const guest = await guestAccount(f);
  const other = (await f.issue(true, guest)).secret;
  const key = await f.spend();
  const stop = async () => {
    const caller = new AbortController();
    const response = await f.app.request(
      f.env.API_ORIGIN + chatPath,
      {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + key,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ ...paidInput, stream: true }),
        signal: caller.signal,
      },
      f.env,
    );
    assert.equal(response.status, 200);
    assert.ok(response.body);
    const reader = response.body.getReader();
    assert.ok((await reader.read()).value);
    caller.abort();
    await reader.read().catch(() => undefined);
    await reader.closed.catch(() => undefined);
    const id = response.headers.get('x-request-id');
    assert.ok(id);
    return id;
  };
  const settled = () => Promise.all(tasks);
  return { f, key, other, stop, settled, lookups };
}

void test('cancelling a paid answer leaves the seller open to other customers and charges the receipt at once', async (t) => {
  const { f, other, stop, settled, lookups } = await cancelled(t, () => true);
  const id = await stop();
  assert.equal((await f.post(other)).status, 200);
  await settled();
  assert.equal(lookups.length, 1);
  const { availableMicros, heldMicros } = await f.balance();
  assert.equal(heldMicros, 0);
  assert.equal(availableMicros, 4_999_800);
  const { recent } = await f.summary();
  assert.ok(Array.isArray(recent));
  const row = recent.filter(record).find((item) => item.id === id);
  assert.equal(row?.status, 'cancelled');
  assert.equal(row?.costMicros, 200);
});

void test('a paid stream that fails is checked at once and reopens the seller to other customers', async (t) => {
  const text = first + 'data: {"error":{}}\n\n';
  const f = await cancelled(t, () => true, text);
  const reply = await f.f.post(f.key, { ...paidInput, stream: true });
  await reply.text().catch(() => undefined);
  await f.settled();
  assert.equal((await f.f.balance()).heldMicros, 0);
  assert.equal((await f.f.post(f.other)).status, 200);
});

void test('a cancelled answer without a receipt is swept before its deadline and blocks the seller only after it', async (t) => {
  let ready = false;
  const { f, other, stop, lookups } = await cancelled(t, () => ready);
  const id = await stop();
  const bridge = connect(f, (lineId, seller) => {
    const { usage, gyblos_execution, gyblos_payment } = paidReply();
    return ready
      ? {
          status: 200,
          data: {
            lineId,
            seller,
            model: merchantModel.model,
            choices: [{ finish_reason: 'stop' }],
            usage,
            gyblos_execution,
            gyblos_payment,
          },
        }
      : { status: 503, data: {} };
  });
  await bridge.run();
  assert.equal(bridge.calls.length, 1);
  assert.equal((await f.balance()).heldMicros, 502000);
  assert.equal((await f.post(other)).status, 200);
  f.db.raw
    .prepare('UPDATE managed_calls SET review=?,checked=NULL WHERE id=?')
    .run(Date.now(), id);
  assert.equal((await f.post(other)).status, 503);
  ready = true;
  await bridge.run();
  assert.equal((await f.balance()).heldMicros, 0);
  assert.equal((await f.post(other)).status, 200);
  assert.ok(lookups.length <= 1);
});

void test('cancelling repeatedly cannot take more than two places of a seller', async (t) => {
  const { f, key, other, stop } = await cancelled(t, () => false);
  await stop();
  await stop();
  assert.equal((await f.post(key)).status, 429);
  assert.equal((await f.post(other)).status, 200);
});

void test('the real buyer finishes a cancelled answer and keeps its receipt', async (t) => {
  const finishing = batchDeferred<void>();
  t.after(() => finishing.resolve());
  const f = await fixture(t, undefined, false, finishing.promise);
  const service = managedBuyer(f.settingsHost);
  const caller = new AbortController();
  const job = ask();
  const response = await service.run(
    'chat',
    { ...job, chat: { ...job.chat, stream: true } },
    caller.signal,
  );
  assert.equal(response.status, 200);
  assert.ok(response.body);
  const reader = response.body.getReader();
  assert.ok((await reader.read()).value);
  caller.abort();
  await assert.rejects(async () => {
    while (!(await reader.read()).done);
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  finishing.resolve();
  const { chat, ...line } = job;
  const lookup = { ...line, model: chat.model };
  let receipt: Response | undefined;
  for (let attempt = 0; attempt < 40; attempt++) {
    receipt = await service.run('receipt', lookup, t.signal);
    if (receipt.status === 200) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(receipt?.status, 200);
  assert.equal((await asMap(receipt)).lineId, job.requestId);
  assert.equal(f.accepted.length, 1);
});

const pause = () => new Promise((resolve) => setTimeout(resolve, 50));

void test('a cancel before the buyer accepts the request keeps proof that nothing was sent', async (t) => {
  const f = await fixture(t);
  for (const late of [false, true]) {
    const caller = new AbortController();
    const service = managedBuyer(f.settingsHost, async (request) => {
      const { method } = request;
      if (method === 'GET' && !request.headers.has('gyblos-managed-receipt'))
        if (!late) caller.abort();
      const response = await fetch(request);
      if (method === 'POST') caller.abort();
      return response;
    });
    const { chat, ...line } = { ...ask(), maxAtomic: '50' };
    if (late) Object.assign(f.changed, { maxAtomic: '99' });
    await service.run('chat', { ...line, chat }, caller.signal);
    const lookup = { ...line, model: chat.model };
    const proof = await service.run('receipt', lookup, t.signal);
    assert.equal(proof.status, 422);
    const data = await asMap(proof);
    assert.deepEqual(data.error, { gyblos_uncharged: true });
    assert.equal(data.lineId, line.requestId);
    const other = { ...lookup, maxAtomic: '49' };
    assert.equal((await service.run('receipt', other, t.signal)).status, 503);
  }
  assert.equal(f.accepted.length, 0);
});

void test('a merchant request cancelled while it waits keeps proof that it never ran', async (t) => {
  const started = batchDeferred<void>();
  const resume = batchDeferred<void>();
  t.after(() => resume.resolve());
  const f = await merchantFlow(t, {
    send: async () => {
      started.resolve();
      await resume.promise;
      return Response.json({}, { status: 500 });
    },
  });
  const running = f.run(f.input());
  await started.promise;
  const caller = new AbortController();
  const waiting = f.input();
  const answer = f.run(waiting, caller.signal);
  await pause();
  caller.abort();
  resume.resolve();
  await Promise.all([running, answer]);
  const { requestId, seller } = waiting;
  const proof = await f
    .service()
    .operator.run('receipt', { requestId, seller }, t.signal);
  assert.equal(proof.status, 422);
  const data = await asMap(proof);
  assert.equal(data.lineId, requestId);
  assert.equal(f.calls.includes(requestId), false);
});

void test('receipt lookups and cancelled answers never take the place of a paid call in the connector', async () => {
  const seller = 'a'.repeat(64);
  const sent: Record<string, unknown>[] = [];
  const started: string[] = [];
  const pipe = receiver(
    {
      readyState: 1,
      bufferedAmount: 0,
      terminate: () => assert.fail('terminated'),
      send: (raw) => void sent.push(JSON.parse(raw)),
    },
    async (command) => {
      started.push(command);
      return new Promise<Response>(() => {});
    },
    { account: 'managed-' + seller, nativeCapacity: 2 },
  );
  const call = (command: 'chat' | 'receipt') => {
    const id = crypto.randomUUID();
    const { chat, ...line } = ask();
    pipe.receive(
      JSON.stringify({
        id,
        type: 'request',
        command,
        body:
          command === 'chat'
            ? { ...line, chat }
            : { ...line, model: chat.model },
      }),
    );
    return id;
  };
  pipe.receive(JSON.stringify({ id: call('chat'), type: 'cancel' }));
  call('receipt');
  call('chat');
  call('chat');
  assert.deepEqual(started, ['chat', 'receipt', 'chat', 'chat']);
  const refused = call('chat');
  await pause();
  assert.deepEqual(
    sent.filter((frame) => frame.id === refused),
    [
      { id: refused, type: 'head', status: 503, sse: false },
      {
        id: refused,
        type: 'chunk',
        data: '{"error":{"gyblos_never_sent":true}}',
      },
      { id: refused, type: 'end' },
    ],
  );
  pipe.cancel();
});

void test('cancelled answers never delay the check of a payment that blocks its seller', async (t) => {
  const f = await managedGateway(t, async () =>
    Response.json({}, { status: 502 }),
  );
  const offers = Array.from({ length: 13 }, (_, i) =>
    listing('queue' + i, i.toString(16).padStart(64, '0')),
  );
  f.configure(offers);
  await f.fund(1000);
  const key = await f.spend();
  const ids: string[] = [];
  for (const offer of offers) {
    const model = 'managed/' + offer.models[0]?.alias;
    const answer = await f.post(key, { ...paidInput, model });
    ids.push(answer.headers.get('x-request-id') ?? '');
  }
  f.db.raw
    .prepare('UPDATE managed_calls SET review=?')
    .run(Date.now() + 225000);
  f.db.raw.exec("UPDATE requests SET status='cancelled'");
  f.db.raw
    .prepare('UPDATE managed_calls SET review=0,checked=1 WHERE id=?')
    .run(ids[0]!);
  const bridge = connect(f, () => ({ status: 503, data: {} }));
  await bridge.run();
  const checked = bridge.calls.map(
    ({ body }) => record(body) && body.requestId,
  );
  assert.equal(checked.length, 12);
  assert.ok(checked.includes(ids[0]!));
});

void test('a request the merchant finds invalid keeps proof that it never ran', async (t) => {
  const f = await merchantFlow(t);
  const input = { ...f.input(), maxAtomic: '1' };
  const refused = await f.run(input);
  assert.equal(refused.status, 400);
  const { requestId, seller } = input;
  const proof = await f
    .service()
    .operator.run('receipt', { requestId, seller }, t.signal);
  assert.equal(proof.status, 422);
  assert.equal(f.calls.length, 0);
});

void test('a repeated request ID never replaces a receipt with proof of no charge', async (t) => {
  const f = await fixture(t);
  let down = false;
  const service = managedBuyer(f.settingsHost, (request) =>
    down
      ? Promise.resolve(new Response(null, { status: 503 }))
      : fetch(request),
  );
  const { chat, ...line } = ask();
  const paid = await service.run('chat', { ...line, chat }, t.signal);
  assert.equal(paid.status, 200);
  await paid.text();
  down = true;
  const again = await service.run('chat', { ...line, chat }, t.signal);
  assert.equal(again.status, 503);
  down = false;
  const lookup = { ...line, model: chat.model };
  assert.equal((await service.run('receipt', lookup, t.signal)).status, 200);
});

void test('a paid request that grows past the size limit is refused before it holds credit', async (t) => {
  const f = await managedGateway(t, () => assert.fail('dispatched'));
  await f.fund();
  const values = Array.from({ length: 50_000 }, () => '1e20').join();
  const body = JSON.stringify({
    ...paidInput,
    tools: [
      { type: 'function', function: { name: 'a', parameters: { enum: [0] } } },
    ],
  }).replace('"enum":[0]', '"enum":[' + values + ']');
  assert.ok(body.length < 512 * 1024);
  const response = await f.app.request(
    f.env.API_ORIGIN + chatPath,
    {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + (await f.spend()),
        'content-type': 'application/json',
      },
      body,
    },
    f.env,
  );
  assert.equal(response.status, 413);
  assert.equal((await f.balance()).heldMicros, 0);
});
