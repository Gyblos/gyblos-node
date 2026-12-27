import assert from 'node:assert/strict';
import { test } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import { JOURNAL_PHASE } from '@gyblos/gateway/merchant-journal';
import { createMerchantBuyer } from '@gyblos/gateway/merchant-runtime';
import { MERCHANT_PATHS } from '@gyblos/gateway/merchant-transport';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { asMap } from './support/gateway';
import { merchantFlow } from './support/gateway-merchant-flow';
import { backends, managedRig } from './support/gateway-merchant-runtime';
import { observedSettlement } from './support/settlement-observation';

void test('a restart completes the original confirmed opening when the seller missed its open checkpoint', async (t) => {
  const f = await merchantFlow(t);
  const clock = t.mock.method(f.rig.sellerOptions, 'now', () => {
    if (f.rig.calls.includes('deposit')) throw Error('checkpoint interrupted');
    return f.rig.now();
  });
  const failed = await f.run(f.input());
  clock.mock.restore();
  assert.equal(failed.status, 502);
  assert.deepEqual(f.rig.calls, ['deposit']);
  assert.equal(f.calls.length, 0);
  await f.restart();
  const { runtime } = f.service();
  const local = runtime.buyer.buyer.snapshot();
  const remote = runtime.seller.snapshot();
  assert.equal(local.state, SESSION_STATES.OPEN);
  assert.ok(remote);
  assert.equal(remote.state, SESSION_STATES.OPENING);
  assert.equal(remote.channelId, local.channelId);
  const openings = () =>
    f.paths.filter((path) => path === MERCHANT_PATHS.OPEN).length;
  const before = openings();
  for (const patch of [
    { channelId: 'different' },
    { reservedAtomic: '1' },
    { cumulativeAtomic: '1' },
    { expiresAt: remote.expiresAt + 1 },
  ]) {
    const mismatch = t.mock.method(runtime.seller, 'snapshot', () => ({
      ...remote,
      ...patch,
    }));
    assert.equal((await f.run(f.input())).status, 502);
    mismatch.mock.restore();
    assert.equal(openings(), before);
    assert.equal(f.calls.length, 0);
  }
  const next = f.input();
  assert.equal((await f.run(next)).status, 200);
  assert.deepEqual(f.calls, [next.requestId]);
  assert.deepEqual(f.rig.calls, ['deposit']);
  assert.deepEqual(runtime.seller.snapshot(), runtime.buyer.buyer.snapshot());
});

for (const reason of ['cancel', 'short lifetime'] as const)
  void test(
    'an untouched group is reconciled before dispatch on ' +
      reason +
      ' during reservation',
    async (t) => {
      const f = await merchantFlow(t);
      const { seller, buyer, runtime } = f.service();
      const stop = new AbortController();
      const reserve = seller.reserve;
      const hook = t.mock.method(seller, 'reserve', (id: string) => {
        const result = reserve(id);
        if (reason === 'cancel') stop.abort();
        else f.rig.time(f.rig.terms.expiresAt - 60_000);
        return result;
      });
      const first = f.input();
      const second = f.input();
      const replies = await Promise.all([
        f.run(first, stop.signal),
        f.run(second),
      ]);
      hook.mock.restore();
      assert.equal(f.paths.includes(MERCHANT_PATHS.EXECUTE), false);
      assert.equal(f.calls.length, 0);
      for (const response of replies) {
        assert.ok(response.status >= 400);
        const body = await asMap(response);
        assert.ok(record(body.error) && body.error.gyblos_never_sent === true);
      }
      for (const id of [first.requestId, second.requestId]) {
        const local = buyer.findRequest(id);
        assert.equal(local?.phase, JOURNAL_PHASE.ACKNOWLEDGED);
        assert.deepEqual(local?.started, []);
        assert.equal(seller.findRequest(id)?.phase, JOURNAL_PHASE.ACKNOWLEDGED);
      }
      assert.equal(runtime.buyer.buyer.snapshot().reservedAtomic, '0');
      assert.equal(runtime.seller.active().snapshot().reservedAtomic, '0');
      assert.equal(runtime.buyer.buyer.snapshot().cumulativeAtomic, '0');
      assert.deepEqual(f.rig.calls, ['deposit']);
      if (reason === 'cancel')
        assert.equal((await f.run(f.input())).status, 200);
    },
  );

void test('a short-lived merchant channel cannot trigger a new deposit', async (t) => {
  const f = await merchantFlow(t);
  f.rig.time(f.rig.terms.expiresAt - 302_000);
  const response = await f.run(f.input());
  assert.ok(response.status >= 400);
  assert.deepEqual(f.rig.calls, []);
  assert.deepEqual(f.calls, []);
});

void test('a seller preflight that consumes the reservation window cannot cause a deposit', async (t) => {
  const f = await merchantFlow(t);
  const { runtime } = f.service();
  const snapshot = runtime.seller.snapshot;
  t.mock.method(runtime.seller, 'snapshot', () => {
    f.rig.time(f.rig.terms.expiresAt - 302_000);
    return snapshot();
  });
  const response = await f.run(f.input());
  assert.ok(response.status >= 400);
  assert.deepEqual(f.rig.calls, []);
  assert.deepEqual(f.paths, [MERCHANT_PATHS.SNAPSHOT]);
  assert.deepEqual(f.calls, []);
});

void test('the initial deposit is not handed over when time runs out during preparation', async (t) => {
  const rig = await managedRig();
  await rig.dispose();
  const { buyer } = backends(rig);
  const create = buyer.create;
  buyer.create = async (terms) => {
    const session = await create(terms);
    const open = session.open;
    session.open = async (...args) => {
      const signed = await open(...args);
      rig.time(terms.expiresAt - 302_000);
      return signed;
    };
    return session;
  };
  const runtime = await createMerchantBuyer({
    backend: buyer,
    terms: rig.terms,
    now: rig.now,
  });
  t.after(runtime.dispose);
  let handed = false;
  await assert.rejects(
    runtime.open(async () => {
      handed = true;
      return runtime.buyer.snapshot();
    }),
  );
  assert.equal(handed, false);
  assert.deepEqual(rig.calls, []);
});

void test('an open channel near expiry declines new merchant batches before reserving', async (t) => {
  const f = await merchantFlow(t);
  assert.equal((await f.run(f.input())).status, 200);
  const paths = f.paths.length;
  f.rig.time(f.rig.terms.expiresAt - 1_000);
  const refused = f.input();
  const response = await f.run(refused);
  assert.equal(f.calls.length, 1);
  assert.ok(response.status >= 400);
  const body = await asMap(response);
  assert.ok(record(body.error) && body.error.gyblos_never_sent === true);
  assert.equal(f.service().buyer.findRequest(refused.requestId), undefined);
  assert.equal(f.service().runtime.buyer.buyer.snapshot().reservedAtomic, '0');
  assert.equal(f.paths.length, paths);
});

for (const stage of [
  'before seller admission',
  'during the seller journal write',
] as const)
  void test(
    'a reserved batch that expires ' + stage + ' never reaches the engine',
    async (t) => {
      const f = await merchantFlow(t);
      const { seller, buyer } = f.service();
      const expire = () => f.rig.time(f.rig.terms.expiresAt);
      if (stage === 'before seller admission') {
        const start = buyer.startAll;
        t.mock.method(buyer, 'startAll', (id: string) => {
          const result = start(id);
          expire();
          return result;
        });
      } else {
        const start = seller.startAsync;
        t.mock.method(
          seller,
          'startAsync',
          async (id: string, requestId: string) => {
            const result = await start(id, requestId);
            expire();
            return result;
          },
        );
      }
      const input = f.input();
      const response = await f.run(input);
      assert.ok(response.status >= 400);
      assert.equal(f.paths.includes(MERCHANT_PATHS.EXECUTE), true);
      assert.equal(f.calls.length, 0);
      assert.equal(
        f.service().runtime.seller.active().snapshot().cumulativeAtomic,
        '0',
      );
      const { requestId } = input;
      const receipt = () =>
        f
          .service()
          .operator.run(
            'receipt',
            { requestId, seller: input.seller },
            new AbortController().signal,
          );
      assert.equal(buyer.findRequest(requestId)?.phase, JOURNAL_PHASE.READY);
      assert.deepEqual(buyer.findRequest(requestId)?.started, [requestId]);
      assert.equal(seller.findRequest(requestId)?.results[0]?.unsent, true);
      await f.restart();
      assert.equal((await receipt()).status, 409);
      t.mock.method(
        f.rig,
        'observeAt',
        (...[paths, channelId]: Parameters<typeof f.rig.observeAt>) =>
          observedSettlement(paths, {
            channelId,
            chargedAtomic: '0',
            refundedAtomic: f.rig.terms.depositAtomic,
            transaction: 'synthetic-final-close',
          }),
      );
      const result = await receipt();
      assert.equal(result.status, 422);
      assert.equal((await asMap(result)).lineId, requestId);
      await f.restart();
      const entry = f.service().buyer.findRequest(requestId);
      assert.equal(entry?.phase, JOURNAL_PHASE.DECLINED);
      assert.deepEqual(entry.started, [requestId]);
      assert.equal((await receipt()).status, 422);
      assert.equal(f.calls.length, 0);
      assert.deepEqual(f.rig.calls, ['deposit']);
    },
  );

for (const fault of ['lostReserve', 'dropReserve'] as const) {
  void test(
    'an untouched batch recovers zero cost after a reservation disconnect: ' +
      fault,
    async (t) => {
      const f = await merchantFlow(t);
      const input = f.input();
      f.behavior[fault] = true;
      const first = await f.run(input);
      assert.equal(first.status, 502);
      const body = await asMap(first);
      assert.ok(record(body.error) && body.error.gyblos_never_sent === true);
      assert.equal(f.calls.length, 0);
      f.behavior[fault] = false;
      await f.restart();
      const { operator, runtime, buyer } = f.service();
      await operator.recover();
      await operator.recover();
      assert.equal(runtime.buyer.buyer.snapshot().reservedAtomic, '0');
      assert.equal(runtime.seller.active().snapshot().reservedAtomic, '0');
      assert.equal(runtime.buyer.buyer.snapshot().cumulativeAtomic, '0');
      assert.equal(
        buyer.findRequest(input.requestId)?.phase,
        JOURNAL_PHASE.ACKNOWLEDGED,
      );
      const receipt = await operator.run(
        'receipt',
        { requestId: input.requestId, seller: input.seller },
        new AbortController().signal,
      );
      assert.equal(receipt.status, 422);
      assert.equal((await asMap(receipt)).lineId, input.requestId);
      assert.equal(f.calls.length, 0);
      assert.equal((await f.run(f.input())).status, 200);
      assert.equal(f.calls.length, 1);
      assert.deepEqual(f.rig.calls, ['deposit']);
      assert.equal((await operator.closeChannel()).chargedAtomic, '82');
    },
  );
}

void test('losing a verified invoice never re-executes the original prompt', async (t) => {
  const f = await merchantFlow(t);
  f.behavior.lostInvoice = true;
  const input = f.input();
  assert.equal((await f.run(input)).status, 502);
  assert.equal(
    f.service().buyer.findRequest(input.requestId)?.phase,
    JOURNAL_PHASE.READY,
  );
  f.behavior.lostInvoice = false;
  await f.restart();
  await f.service().operator.recover();
  assert.equal(
    f.service().buyer.findRequest(input.requestId)?.phase,
    JOURNAL_PHASE.ACKNOWLEDGED,
  );
  assert.equal(f.paths.filter((p) => p === MERCHANT_PATHS.APPROVE).length, 1);
  assert.deepEqual(f.calls, [input.requestId]);
  assert.equal((await f.service().operator.closeChannel()).chargedAtomic, '82');
});

void test(
  'streaming forwards a token before final accounting, and rejects a second call at seller capacity',
  { timeout: 30000 },
  async (t) => {
    const barrier = batchDeferred<void>();
    const f = await merchantFlow(t, {
      capacity: 1,
      actualHttp: true,
      send: async () => {
        const encode = (data: unknown) =>
          new TextEncoder().encode('data: ' + JSON.stringify(data) + '\n\n');
        return new Response(
          new ReadableStream<Uint8Array>({
            async start(out) {
              out.enqueue(
                encode({
                  choices: [
                    { delta: { content: 'early' }, finish_reason: null },
                  ],
                }),
              );
              await barrier.promise;
              out.enqueue(
                encode({
                  choices: [
                    { delta: { content: 'late' }, finish_reason: 'stop' },
                  ],
                }),
              );
              out.enqueue(
                encode({
                  choices: [],
                  usage: {
                    prompt_tokens: 25,
                    completion_tokens: 128,
                    total_tokens: 153,
                  },
                }),
              );
              out.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
              out.close();
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });
    const request = f.input(true);
    const response = await f.run(request);
    const reader = response.body?.getReader();
    assert.ok(reader);
    try {
      const part = new TextDecoder().decode((await reader.read()).value);
      assert.match(part, /early/);
      assert.doesNotMatch(part, /late|gyblos_payment|DONE/);
      assert.equal(
        f.service().runtime.buyer.buyer.snapshot().cumulativeAtomic,
        '0',
      );
      assert.equal((await f.run(f.input())).status, 429);
      assert.equal((await f.run(request)).status, 409);
    } finally {
      barrier.resolve();
    }
    let rest = '';
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      rest += new TextDecoder().decode(next.value);
    }
    assert.match(rest, /late/);
    assert.match(rest, /gyblos_payment/);
    assert.ok(rest.endsWith('data: [DONE]\n\n'));
    assert.equal(f.calls.length, 1);
    assert.equal(
      f.service().runtime.buyer.buyer.snapshot().cumulativeAtomic,
      '82',
    );
  },
);
