import assert from 'node:assert/strict';
import { test } from 'node:test';

import { questionLine } from '@gyblos/buyer/question-line';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { BUYER_API_KEY_STORAGE } from '@gyblos/node/constants';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import {
  BUYER_KEY_CHARGE,
  BUYER_KEY_CODES,
} from '@gyblos/protocol/buyer-api-keys';

import { batchDeferred } from './support/batch-deferred';
import { line, names, reserve } from './support/question-line';

void test('C03 a negotiated HTTP window holds 500 for one key, keeps other callers and body bytes bounded', () => {
  const buyer = questionLine(2, () => 500);
  const a = buyer.of('a', 1000);
  const b = buyer.of('b', 1000);
  const other = buyer.of('other', 1000);
  const releases = Array.from({ length: 500 }, () => {
    assert.equal(a.full(), false);
    return a.hold();
  });
  assert.equal(a.full(), true);
  assert.equal(b.full(), false);
  const held = Array.from({ length: 16 }, () => b.hold());
  assert.equal(other.full(), true);
  for (const leave of releases) leave();
  for (const leave of held) leave();
  const large = buyer.of('a', BATCH_CHANNEL.requestBytes);
  const unknown = buyer.of('b');
  const bodies = Array.from({ length: 16 }, () => large.hold());
  assert.equal(large.full(), true);
  assert.equal(unknown.full(), false);
  const chunks = Array.from({ length: 16 }, () => unknown.hold());
  assert.equal(other.full(), true);
  bodies.pop()!();
  assert.equal(other.full(), false);
  for (const leave of [...bodies, ...chunks]) leave();
});

void test('C03 queued keys rotate across window growth, cancellation and shrink without oversubscription', async (t) => {
  let width = 2;
  const buyer = questionLine(2, () => width);
  const order: string[] = [];
  const cancelled = new AbortController();
  const jobs = Array.from({ length: 9 }, () => batchDeferred<void>());
  const run = (key: string, i: number, signal = t.signal) =>
    buyer.of(key).schedule(signal, async () => {
      order.push(key + i);
      await jobs[i]!.promise;
    });
  const all = [
    run('a', 0),
    run('a', 1),
    run('a', 2),
    run('a', 3),
    run('b', 4),
    run('b', 5),
    run('c', 6),
  ];
  const dropped = run('d', 7, cancelled.signal);
  cancelled.abort();
  await assert.rejects(dropped);
  try {
    width = 5;
    all.push(run('e', 8));
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(order, ['a0', 'a1', 'a2', 'b4', 'c6']);
    width = 2;
    for (const i of [0, 1, 2]) {
      jobs[i]!.resolve();
      await all[i];
    }
    assert.equal(order.length, 5);
    for (const i of [4, 6, 3]) {
      jobs[i]!.resolve();
      await all[i];
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(order.slice(5), ['a3', 'b5', 'e8']);
  } finally {
    for (const job of jobs) job.resolve();
    await Promise.all(all);
  }
});

void test('C03 HTTP forwards the negotiated width, refuses excess per key and drains other keys fairly', async (t) => {
  const host = await line(t, 3, 60_000, () => 20);
  const [a, b, c] = host.secrets;
  const started = await host.askInOrder(names('a', 20), a);
  assert.equal(host.most(), 20);
  assert.equal((await host.ask('over', a).answer).status, 429);
  const [first, second] = await host.askInOrder(['b0', 'b1'], b);
  const [quiet] = await host.askInOrder(['c0'], c);
  await host.end('a0');
  await host.end('a1');
  assert.deepEqual(host.started.slice(20), ['b0', 'c0']);
  for (const request of [...started, first!, second!, quiet!])
    request.call.destroy();
});

async function ledger() {
  let text: string | undefined;
  const files = {
    read: async () => text,
    write: async (value: string) => {
      assert.ok(Buffer.byteLength(value) <= BUYER_API_KEY_STORAGE.MAX_BYTES);
      text = value;
    },
  };
  const scope = {
    network: 'synthetic-network',
    mint: '1'.repeat(32),
    payer: '2'.repeat(32),
  };
  const open = () => createBuyerApiKeys({ files, scope });
  const keys = await open();
  const a = await keys.create('First', '1000');
  const b = await keys.create('Second', '100');
  return { keys, open, a, b };
}

void test('C03 500 bound reservations survive restart without charging or fencing an unrelated seller', async () => {
  const { keys, open, a, b } = await ledger();
  for (let index = 0; index < 500; index++) {
    const op = keys.operation(a.id);
    const request = reserve(String(index).padStart(32, '0'), '1');
    await op.reserve(request);
    await op.bindExecution(request.requestId, 'a'.repeat(64));
  }
  await assert.rejects(keys.operation(a.id).reserve(reserve('extra', '1')), {
    code: BUYER_KEY_CODES.CAPACITY,
  });
  const unrelated = keys.operation(b.id);
  await unrelated.reserve({
    ...reserve('other', '2'),
    sellerNodeId: 'c'.repeat(64),
  });
  await unrelated.complete('1', BUYER_KEY_CHARGE.APPROVED);
  await keys.close();
  const reopened = await open();
  assert.deepEqual(
    (await reopened.snapshot()).keys.map((k) => [
      k.reservedAtomic,
      k.spentAtomic,
    ]),
    [
      ['500', '0'],
      ['0', '1'],
    ],
  );
  assert.equal(await reopened.blocked('b'.repeat(64)), true);
  assert.equal(await reopened.blocked('c'.repeat(64)), false);
  await reopened.close();
});

void test('C03 a full private key ledger refuses new reservations before writing and leaves space for execution binding', async () => {
  const { keys, open, a } = await ledger();
  const operations = [];
  for (let index = 0; index < 500; index++) {
    const op = keys.operation(a.id);
    const request = reserve(String(index).padStart(128, '\u0001'), '1');
    try {
      await op.reserve(request);
    } catch (error) {
      assert.equal(
        error instanceof Error && error.message,
        BUYER_KEY_CODES.CAPACITY,
      );
      break;
    }
    operations.push({ op, request });
  }
  assert.ok(operations.length > 32 && operations.length < 500);
  for (const { op, request } of operations)
    await op.bindExecution(request.requestId, 'a'.repeat(64));
  await keys.close();
  const reopened = await open();
  assert.equal(
    (await reopened.snapshot()).keys[0]?.reservedAtomic,
    String(operations.length),
  );
  await reopened.close();
});

void test('C03 one busy key at width 500 leaves the next freed turn to the waiting key', async (t) => {
  const buyer = questionLine(2, () => 500);
  const open = batchDeferred<void>();
  const newKey = batchDeferred<void>();
  const group = Array.from({ length: 500 }, () => batchDeferred<void>());
  let running = 0;
  let peak = 0;
  const first = group.map((job) =>
    buyer.of('first', 1024).schedule(t.signal, async () => {
      peak = Math.max(peak, ++running);
      await job.promise;
      running--;
    }),
  );
  const next = buyer.of('other', 1024).schedule(t.signal, async () => {
    open.resolve();
    peak = Math.max(peak, ++running);
    await newKey.promise;
    running--;
  });
  try {
    assert.equal(running, 500);
    group[0]!.resolve();
    await first[0];
    await open.promise;
    assert.equal(running, 500);
    assert.equal(peak, 500);
  } finally {
    for (const job of group) job.resolve();
    newKey.resolve();
    await Promise.all([...first, next]);
  }
});
