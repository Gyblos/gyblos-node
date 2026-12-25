import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { reconciledEligibility } from '@gyblos/buyer/channel-observer';
import { doubtfulWithKeys } from '@gyblos/buyer/session-routing';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import {
  blockProduct,
  blockTestMeter,
  configureBlockEngine,
} from './support/batch-block-product';
import { batchDeferred } from './support/batch-deferred';
import { sessionRig } from './support/batch-session';
import { multisellerLoopback } from './support/multiseller-session';

async function refusingProduct(t: TestContext, blocks: boolean) {
  const f = await blockProduct({ blocks });
  t.after(f.close);
  const exchange = f.service.exchange;
  let refusals = 0;
  f.service.exchange = async (...args) => {
    if (args[0].method === BATCH_METHODS.EXECUTE && refusals > 0) {
      refusals--;
      throw new BatchChannelError(SESSION_CODES.BUSY);
    }
    return exchange(...args);
  };
  return {
    f,
    refuse: (times: number) => (refusals = times),
    ask: async (index: number) =>
      f.buyer.execute(await f.offers.quote(index), f.offers.input),
  };
}

for (const blocks of [true, false])
  void test(`a seller busy for a moment with another buyer keeps its channel open (blocks: ${blocks})`, async (t) => {
    const { f, refuse, ask } = await refusingProduct(t, blocks);
    await ask(1);
    const channelId = f.f.buyer.snapshot().channelId;
    for (const index of [2, 4]) {
      refuse(1);
      await assert.rejects(
        ask(index),
        (error) => error instanceof UnsentSellerBusyError && error.waitable,
      );
      assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
      await ask(index + 1);
    }
    assert.equal(f.f.buyer.snapshot().channelId, channelId);
    assert.deepEqual(f.f.calls, ['deposit']);
  });

void test('a seller that refuses twice in a row without holding anything gets its channel closed', async (t) => {
  const { f, refuse, ask } = await refusingProduct(t, true);
  await ask(1);
  refuse(2);
  await assert.rejects(ask(2), UnsentSellerBusyError);
  assert.deepEqual(f.f.calls, ['deposit']);
  await assert.rejects(ask(3), UnsentSellerBusyError);
  assert.deepEqual(f.f.calls, ['deposit', 'refund']);
});

for (const blocks of [true, false])
  void test(`a busy refusal after text was shown leaves the question in doubt (blocks: ${blocks})`, async (t) => {
    const f = await blockProduct({ blocks });
    t.after(f.close);
    const exchange = f.service.exchange;
    f.service.exchange = (...args) =>
      exchange(...args).catch((error: unknown) => {
        if (args[0].method === BATCH_METHODS.EXECUTE)
          throw new BatchChannelError(SESSION_CODES.BUSY);
        throw error;
      });
    f.offers.generate(async (input) => {
      await input.onText?.(blocks ? 'aa ' : 'a');
      throw new Error('Synthetic engine interruption');
    });
    let shown = '';
    await assert.rejects(
      f.buyer.execute(
        await f.offers.quote(1),
        f.offers.input,
        undefined,
        async (text) => {
          shown += text;
        },
      ),
      (error) => !(error instanceof UnsentSellerBusyError),
    );
    assert.notEqual(shown, '');
    assert.notEqual(f.f.buyer.snapshot().reservedAtomic, '0');
    assert.deepEqual(f.f.calls, ['deposit']);
  });

async function blockSellers(t: TestContext) {
  const fixture = await multisellerLoopback(
    null,
    undefined,
    undefined,
    undefined,
    undefined,
    true,
  );
  t.after(fixture.close);
  for (const offers of fixture.offers) configureBlockEngine(offers);
  return fixture;
}

const said = (content: string) => ({
  messages: [{ role: FREE_CHAT_ROLES.USER, content }],
  maxTokens: 10,
});

for (const [name, text] of [
  ['an acknowledged paid part', 'aa '],
  ['a signed part whose acknowledgement was lost', 'aa '],
  ['a signed last part whose acknowledgement was lost', 'aa'],
] as const)
  void test(`a question with ${name} in doubt is not sold again by another seller, also after a restart`, async (t) => {
    const fixture = await blockSellers(t);
    const [first, second] = fixture.offers;
    const seller = fixture.a.seller();
    const lose = (...methods: ('snapshot' | 'close' | 'accept')[]) => {
      for (const method of methods)
        t.mock.method(seller, method, () => {
          throw new Error('seller unreachable');
        });
    };
    const lost = name !== 'an acknowledged paid part';
    first!.generate(async (input) => {
      if (lost)
        t.mock.method(seller, 'acceptBlock', async () => {
          lose('snapshot', 'close', 'accept');
          throw new Error('seller unreachable');
        });
      await input.onText?.(text);
      if (!lost) lose('snapshot', 'close', 'accept');
      if (text.endsWith(' ')) throw new Error('Synthetic engine interruption');
      return {
        text,
        finishReason: ENGINE_DONE_REASONS.STOP,
        usage: {
          inputTokens: 2,
          outputTokens: text.length,
          totalDurationNs: 0,
          loadDurationNs: 0,
          inputDurationNs: 0,
          outputDurationNs: 0,
        },
      };
    });
    const options = { ...fixture.options, meter: blockTestMeter };
    const buyer = createBuyerSessionPool(options);
    t.after(buyer.close);
    const cut = said('the question that was cut');
    await assert.rejects(buyer.execute(await first!.quote(1), cut, t.signal));
    const [row] = await inspectBatchPool(fixture.paths);
    assert.notEqual(row?.stored?.snapshot.cumulativeAtomic, '0');
    const refused = { code: SESSION_CODES.STATUS_UNKNOWN };
    await assert.rejects(
      buyer.execute(await second!.quote(2), cut, t.signal),
      refused,
    );
    await assert.rejects(
      buyer.checkInterruptedQuestion(cut, undefined, t.signal),
      refused,
    );
    assert.equal(second!.generations(), 0);
    await buyer.execute(await second!.quote(3), said('another one'), t.signal);
    assert.equal(second!.generations(), 1);
    await buyer.close();
    const restarted = createBuyerSessionPool(options);
    t.after(restarted.close);
    await assert.rejects(
      restarted.execute(await second!.quote(4), cut, t.signal),
      refused,
    );
    assert.equal(second!.generations(), 1);
  });

void test('a question settled for less than its signed parts is not sold again either', async (t) => {
  const fixture = await blockSellers(t);
  const [first, second] = fixture.offers;
  const seller = fixture.a.seller();
  const acceptBlock = seller.acceptBlock.bind(seller);
  let parts = 0;
  t.mock.method(
    seller,
    'acceptBlock',
    async (...args: Parameters<typeof acceptBlock>) => {
      if (++parts > 1) throw new Error('seller unreachable');
      return acceptBlock(...args);
    },
  );
  first!.generate(async (input) => {
    await input.onText?.('aa ');
    await input.onText?.('bb ');
    throw new Error('Synthetic engine interruption');
  });
  const buyer = createBuyerSessionPool({
    ...fixture.options,
    meter: blockTestMeter,
  });
  t.after(buyer.close);
  const cut = said('the question that was cut');
  await assert.rejects(buyer.execute(await first!.quote(1), cut, t.signal));
  const settled = await seller.close();
  await buyer.reconcile(t.signal, fixture.a.terms.sellerNodeId);
  const [row] = await inspectBatchPool(fixture.paths);
  assert.equal(row?.stored?.snapshot.state, SESSION_STATES.CLOSED);
  assert.ok(
    BigInt(settled.chargedAtomic) <
      BigInt(row.stored.snapshot.cumulativeAtomic),
  );
  assert.notEqual(settled.chargedAtomic, '0');
  assert.equal(row.stored.archivedProof, undefined);
  await assert.rejects(buyer.execute(await second!.quote(2), cut, t.signal), {
    code: SESSION_CODES.STATUS_UNKNOWN,
  });
  assert.equal(second!.generations(), 0);
});

void test('two equal questions asked at once to two sellers both run', async (t) => {
  const fixture = await blockSellers(t);
  const [first, second] = fixture.offers;
  const shown = batchDeferred<void>();
  const resume = batchDeferred<void>();
  const buyer = createBuyerSessionPool({
    ...fixture.options,
    meter: blockTestMeter,
  });
  t.after(buyer.close);
  const same = said('the same question');
  const running = buyer.execute(
    await first!.quote(1),
    same,
    t.signal,
    async () => {
      shown.resolve();
      await resume.promise;
    },
  );
  await shown.promise;
  const other = buyer.execute(await second!.quote(2), same, t.signal);
  await other.finally(() => resume.resolve());
  await running;
  assert.equal(second!.generations(), 1);
});

async function stuckRecovery(t: TestContext, operationMs?: number) {
  const fixture = await multisellerLoopback(null);
  const buyer = createBuyerSessionPool({
    ...fixture.options,
    ...(operationMs && { operationMs }),
  });
  t.after(async () => {
    await buyer.close();
    await fixture.close();
  });
  const [first, second] = fixture.offers;
  await buyer.execute(await first!.quote(1), first!.input, t.signal);
  await buyer.execute(await second!.quote(2), second!.input, t.signal);
  return { fixture, buyer, first: first!, second: second! };
}

void test('settling every channel does not spend the whole time waiting for one seller in recovery', async (t) => {
  const { fixture, buyer, first } = await stuckRecovery(t, 4000);
  const seller = fixture.a.seller();
  const accept = t.mock.method(seller, 'accept', async () => {
    throw new Error('Synthetic lost approval');
  });
  await buyer.execute(await first.quote(3), first.input, t.signal);
  accept.mock.restore();
  const asked = batchDeferred<void>();
  const resume = batchDeferred<void>();
  t.mock.method(seller, 'accept', async () => {
    asked.resolve();
    await resume.promise;
    throw new Error('Synthetic lost approval');
  });
  const recovering = buyer.unresolved(fixture.a.terms.sellerNodeId);
  try {
    await asked.promise;
    await assert.rejects(buyer.settle(t.signal), {
      code: SESSION_CODES.UNVERIFIED,
    });
    assert.equal(
      (await inspectBatchPool(fixture.paths)).some(
        (entry) =>
          entry.terms.sellerNodeId === fixture.b.terms.sellerNodeId &&
          entry.stored?.snapshot.state === SESSION_STATES.OPEN,
      ),
      false,
    );
  } finally {
    resume.resolve();
  }
  await recovering;
});

void test('a silent seller does not refuse the review of another one', async (t) => {
  const { fixture, buyer } = await stuckRecovery(t);
  const { a, b } = fixture;
  fixture.stall(a.terms.sellerNodeId);
  const silent = new AbortController();
  const waiting = buyer.reconcile(silent.signal, a.terms.sellerNodeId);
  await buyer.reconcile(t.signal, b.terms.sellerNodeId);
  assert.ok((fixture.observations.get(b.terms.sellerNodeId) ?? 0) > 0);
  silent.abort();
  fixture.stall(undefined);
  await waiting.catch(() => undefined);
});

void test('reconciling one seller leaves the other sellers free to answer', async (t) => {
  const { fixture, buyer, second } = await stuckRecovery(t);
  fixture.stall(fixture.b.terms.sellerNodeId);
  const observed = fixture.observations.get(fixture.b.terms.sellerNodeId) ?? 0;
  await buyer.reconcile(t.signal, fixture.a.terms.sellerNodeId);
  assert.equal(
    fixture.observations.get(fixture.b.terms.sellerNodeId) ?? 0,
    observed,
  );
  fixture.stall(undefined);
  await buyer.execute(await second.quote(3), second.input, t.signal);
});

for (const [name, deadlineMs, reads, review] of [
  ['does not answer', 9000, [0], () => new Promise<void>(() => {})],
  ['has no time left', 1000, [600, 600], async () => {}],
  ['ends in a failed chain read', 9000, [0, undefined], async () => {}],
] as const)
  void test(`a channel already known as closed stays closed when its review ${name}`, async (t) => {
    const rig = await sessionRig();
    t.after(rig.dispose);
    await rig.open();
    await rig.serve(1, '40');
    const { buyer: payer, network, mint, sellerNodeId, owner } = rig.terms;
    let read = 0;
    const result = await reconciledEligibility(
      { GYBLOS_HOME: rig.root },
      {
        payer,
        network,
        mint,
        nodeId: sellerNodeId,
        owner,
        replacementAuthorized: false,
      },
      rig.now,
      async () => {
        const waitMs = reads[read++];
        if (waitMs === undefined) throw new Error('synthetic RPC failure');
        await delay(waitMs);
        return SESSION_STATES.CLOSED;
      },
      AbortSignal.timeout(deadlineMs),
      undefined,
      async () => false,
      { reconcileNow: review },
    );
    assert.equal(result.blocker, SESSION_CODES.CLOSED);
  });

void test('automatic selection also leaves out a seller whose only doubt is a key reservation', async () => {
  const sellers = doubtfulWithKeys(
    { doubtful: async () => ['pool'] },
    { keySellers: () => ['key'] },
  );
  assert.deepEqual(await sellers(), ['pool', 'key']);
  const unbound = doubtfulWithKeys({ doubtful: async () => ['pool'] }, {});
  assert.deepEqual(await unbound(), ['pool']);
});
