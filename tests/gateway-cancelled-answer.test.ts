import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import { managedBuyer } from '@gyblos/gateway/host';

import { batchDeferred } from './support/batch-deferred';
import { asMap } from './support/gateway';
import {
  chatPath,
  guestAccount,
  managedGateway,
  merchantModel,
  paidInput,
  paidReply,
} from './support/gateway-managed';
import { ask, fixture } from './support/gateway-managed-buyer';
import { connect } from './support/gateway-recheck';

const first = 'data: {"choices":[{"delta":{"content":"kept"}}]}\n\n';

async function cancelled(t: TestContext, ready: () => boolean) {
  const tasks: Promise<unknown>[] = [];
  const lookups: unknown[] = [];
  const f = await managedGateway(
    t,
    async (_account, command, body) => {
      if (command !== 'receipt')
        return record(body) && record(body.chat) && body.chat.stream
          ? new Response(
              new ReadableStream({
                start: (out) => out.enqueue(new TextEncoder().encode(first)),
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
