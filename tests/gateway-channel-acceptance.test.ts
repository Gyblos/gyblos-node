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
  summaryPath,
} from './support/gateway-managed';
import { merchantFlow } from './support/gateway-merchant-flow';
import { connect } from './support/gateway-recheck';

async function accounts(t: TestContext, drop = false) {
  const merchant = await merchantFlow(t, {
    actualHttp: true,
    ...(!drop && { inputAtomicPerMtok: '120000000' }),
  });
  const terminal = batchDeferred<void>();
  const f = await managedGateway(t, async (account, cmd, data, signal) => {
    assert.equal(account.id, 'managed-' + merchant.settings.sellerNodeId);
    const reply = await merchant.service().operator.run(cmd, data, signal);
    assert.ok(reply.ok);
    if (drop) {
      await reply.arrayBuffer();
      throw Error('Synthetic delivery failure');
    }
    assert.ok(reply.body);
    const reader = reply.body.getReader();
    const first = await reader.read();
    assert.ok(!first.done);
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(first.value);
        },
        async pull(controller) {
          await terminal.promise;
          const next = await reader.read();
          if (next.done) controller.close();
          else controller.enqueue(next.value);
        },
        cancel: () => reader.cancel(),
      }),
      { headers: reply.headers },
    );
  });
  t.after(() => terminal.resolve());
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
  await f.fund(100);
  return { merchant, f, terminal };
}

void test(
  'G01 one shared buyer keeps two accounts solvent when four keys race and the winning key is revoked midstream',
  { timeout: 60000 },
  async (t) => {
    const { merchant, f, terminal } = await accounts(t);
    const guest = await f.session('guest');
    Object.assign(f.checkout, {
      id: 'cs_' + randomUUID(),
      payment_intent: 'pi_' + randomUUID(),
      payment_status: 'unpaid',
      status: 'open',
    });
    assert.equal((await f.request(topupPath, order(101), guest)).status, 200);
    f.markPaid();
    assert.equal((await f.webhook()).status, 200);
    const input = { ...paidInput, max_tokens: 1024, stream: true };
    const groups = await Promise.all(
      [f.cookie, guest].map(async (cookie) => {
        const keys = await Promise.all([
          f.issue(true, cookie),
          f.issue(true, cookie),
        ]);
        return {
          cookie,
          keys,
          initial: cookie === guest ? 1_010_000 : 1_000_000,
        };
      }),
    );
    const headers = { 'Idempotency-Key': 'same-token-across-accounts' };
    try {
      const calls = await Promise.all(
        groups.map(async ({ keys }) =>
          Promise.all(keys.map((key) => f.post(key.secret, input, headers))),
        ),
      );
      const readers = [];
      const winners = new Map<string, string>();
      for (const [index, rows] of calls.entries()) {
        const { cookie, keys, initial } = groups[index]!;
        assert.deepEqual(rows.map((r) => r.status).sort(), [200, 402]);
        const winner = rows.findIndex((r) => r.ok);
        const stream = rows[winner]!;
        const key = keys[winner]!;
        const id = stream.headers.get('x-request-id');
        assert.ok(id);
        winners.set(cookie, id);
        const reader = stream.body?.getReader();
        assert.ok(reader);
        const chunk = await reader.read();
        assert.ok(
          new TextDecoder().decode(chunk.value).includes('token-' + id),
        );
        readers.push(reader);
        const { availableMicros, heldMicros } = await f.balance(cookie);
        assert.ok(typeof heldMicros === 'number' && heldMicros > initial / 2);
        assert.equal(availableMicros, initial - heldMicros);
        assert.equal(
          (await f.request('/api/console/keys/revoke', { id: key.id }, cookie))
            .status,
          200,
        );
        assert.equal((await f.post(key.secret, input)).status, 401);
      }
      terminal.resolve();
      for (const reader of readers) {
        let remaining = '';
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          remaining += new TextDecoder().decode(next.value);
        }
        assert.match(remaining, /\[DONE\]/);
      }
      assert.equal(new Set(winners.values()).size, 2);
      for (const { cookie, initial } of groups) {
        const { availableMicros, heldMicros, entries } =
          await f.balance(cookie);
        assert.ok(Array.isArray(entries));
        for (const kind of ['hold', 'capture'])
          assert.deepEqual(
            entries
              .filter(record)
              .filter((row) => row.kind === kind)
              .map((row) => row.ref),
            [winners.get(cookie)],
          );
        assert.equal(
          availableMicros,
          initial - Math.ceil((25 * 120 + 128 * 0.6) / 0.945),
        );
        assert.equal(heldMicros, 0);
      }
      assert.equal(merchant.calls.length, 2);
      assert.deepEqual(merchant.rig.calls, ['deposit']);
    } finally {
      terminal.resolve();
    }
  },
);

void test(
  'G02 replay the durable receipt after a lost reply and a buyer restart with one account posting',
  { timeout: 60000 },
  async (t) => {
    const { f, merchant } = await accounts(t, true);
    const key = await f.spend();
    const ask = () =>
      f.post(
        key,
        { ...paidInput, max_tokens: 1024 },
        { 'Idempotency-Key': 'dropped-terminal' },
      );
    const lost = await ask();
    assert.equal(lost.status, 502);
    const id = lost.headers.get('x-request-id');
    assert.ok(id);
    assert.equal((await f.balance()).heldMicros, 911);
    await merchant.restart();
    const seller = merchant.settings.sellerNodeId;
    const read = async () =>
      merchant
        .service()
        .operator.run('receipt', { seller, requestId: id }, t.signal);
    const receipt = await asMap(await read());
    assert.equal(receipt.lineId, id);
    assert.deepEqual(await asMap(await read()), receipt);
    const worker = connect(f, (line, node) => {
      assert.equal(line, id);
      assert.equal(node, seller);
      return { status: 200, data: receipt };
    });
    f.db.raw
      .prepare('UPDATE managed_calls SET review=0,checked=NULL WHERE id=?')
      .run(id);
    await Promise.all([worker.run(), worker.run()]);
    await worker.run();
    assert.equal(worker.calls.length, 1);
    assert.deepEqual(await asMap(await read()), receipt);
    const replay = await ask();
    assert.equal(replay.status, 409);
    assert.equal(replay.headers.get('x-request-id'), id);
    assert.equal((await f.balance()).availableMicros, 999917);
    assert.equal((await f.balance()).heldMicros, 0);
    assert.equal(
      (await f.entries()).filter((row) => row.kind === 'capture').length,
      1,
    );
    const { recent } = await asMap(
      await f.request(summaryPath, undefined, f.cookie),
    );
    assert.ok(Array.isArray(recent));
    assert.deepEqual(
      recent
        .filter(record)
        .map((row) => [
          row.id,
          row.status,
          row.input,
          row.output,
          row.costMicros,
        ]),
      [[id, 'error', 25, 128, 83]],
    );
    assert.deepEqual(merchant.calls, [id]);
    assert.equal(
      merchant.paths.filter((path) => path === MERCHANT_PATHS.APPROVE).length,
      1,
    );
    assert.deepEqual(merchant.rig.calls, ['deposit']);
  },
);
