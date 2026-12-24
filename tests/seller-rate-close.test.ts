import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import type { Endpoint } from '@number0/iroh';

import { TRANSPORT_LIMITS, type TransportLimits } from '@gyblos/config';
import { createBuyerBatchSession } from '@gyblos/node/batch-buyer';
import { createSellerBatchSession } from '@gyblos/node/batch-seller';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { CONTROL_ALPN } from '@gyblos/protocol/constants';
import { encodeControlFrame } from '@gyblos/protocol/control-framing';
import {
  meteredExecution,
  type ExecutionQuota,
} from '@gyblos/transport-iroh/batch-quota';
import { createControlTransport } from '@gyblos/transport-iroh/control-client';
import {
  controlRefusal,
  noteExecution,
  sellerWaitMs,
} from '@gyblos/transport-iroh/control-refusal';
import { serveIroh } from '@gyblos/transport-iroh/iroh-server';

import { batchOfferFixture } from './support/batch-iroh-offer';
import { sessionRig } from './support/batch-session';
import { endpoint, within } from './support/native-fixture';
import { NATIVE_TEST_OPTIONS } from './support/native-runtime';

const alpnBytes = (alpn: string) => [...Buffer.from(alpn)];

async function paidSeller(t: TestContext, limits: Partial<TransportLimits>) {
  const seller = await endpoint(undefined, [BATCH_CHANNEL.alpn, CONTROL_ALPN]);
  const peer = await endpoint(undefined, [BATCH_CHANNEL.alpn]);
  const rig = await sessionRig({
    buyerNodeId: peer.id().toString(),
    sellerNodeId: seller.id().toString(),
    transaction: 'ab'.repeat(32),
  });
  const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  const server = serveIroh(
    seller,
    'http://127.0.0.1:1',
    false,
    {
      queryMs: 5_000,
      idleMs: 5_000,
      open: () => assert.fail('No refused connection opens a control session.'),
      respond: async () => assert.fail('No refused connection is answered.'),
    },
    undefined,
    { ...TRANSPORT_LIMITS, ...limits },
    undefined,
    createSellerBatchSession({
      session: rig.seller(),
      terms: rig.terms,
      offers: () => [offers.live],
      now: rig.now,
    }),
  );
  const buyer = createBuyerBatchSession({
    endpoint: peer,
    destination: seller.addr(),
    terms: rig.terms,
    buyer: rig.buyer,
    meter: offers.meter,
    now: rig.now,
    unresolved: async () => false,
    verify: async () => {},
    observe: rig.sellerOptions.observe,
  });
  t.after(async () => {
    await buyer.disconnect();
    await buyer.settled();
    await peer.close();
    await server.close();
    await rig.dispose();
  });
  t.mock.method(Date, 'now', rig.now);
  return {
    seller,
    peer,
    ask: async (index: number) =>
      (await within(buyer.execute(await offers.quote(index), offers.input)))
        .text,
  };
}

async function closeReason(from: Endpoint, seller: Endpoint) {
  const connection = await within(
    from.connect(seller.addr(), alpnBytes(CONTROL_ALPN)),
  );
  return within(connection.closed());
}
const controlTo = (t: TestContext, from: Endpoint, seller: Endpoint) => {
  const transport = createControlTransport(
    from,
    seller.addr(),
    seller.id().toString(),
    { queryMs: 5_000 },
  );
  t.after(() => transport.close());
  return transport;
};

void test(
  'a seller keeps answering a buyer that pays past the allowance of one that does not',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const f = await paidSeller(t, { requestsPerWindow: 2 });
    for (let index = 1; index <= 8; index++)
      assert.equal(await f.ask(index), 'ok!', `answer ${index}`);
  },
);

void test(
  'a buyer at its limit is told only the reason and the wait, and its client reads them',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const f = await paidSeller(t, {
      requestsPerWindow: 2,
      paidRequestsPerWindow: 2,
    });
    for (const index of [1, 2]) await f.ask(index);
    const reason = await closeReason(f.peer, f.seller);
    assert.match(reason, /^closed by peer: limit \d{1,5} \(code 2\)$/);
    await assert.rejects(
      within(controlTo(t, f.peer, f.seller).exchange({})),
      (error: unknown) => {
        const wait = sellerWaitMs(error);
        assert.ok(wait !== undefined && wait > 0 && wait <= 60_000, `${wait}`);
        return true;
      },
    );
  },
);

void test(
  'a buyer refused because others used the seller is not told that it reached its own limit',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const f = await paidSeller(t, { globalRequestsPerWindow: 1 });
    await f.ask(1);
    const other = await endpoint();
    t.after(() => other.close());
    assert.equal(
      await closeReason(other, f.seller),
      'closed by peer: busy (code 2)',
    );
    await assert.rejects(
      within(controlTo(t, other, f.seller).exchange({})),
      (error: unknown) => {
        assert.equal(sellerWaitMs(error), undefined);
        assert.equal((error as { code?: string }).code, 'CONTROL_BUSY');
        return true;
      },
    );
  },
);

for (const [sent, waits] of [
  [30, true],
  [29, false],
] as const)
  void test(
    `an older seller that closes without a reason after ${sent} questions in a minute ${waits ? 'is waited for' : 'is not taken as a limit'}`,
    NATIVE_TEST_OPTIONS,
    async (t) => {
      const seller = await endpoint(undefined, [CONTROL_ALPN]);
      const peer = await endpoint();
      void (async () => {
        for (;;) {
          const incoming = await seller.acceptNext();
          if (!incoming) return;
          (await (await incoming.accept()).connect()).close(1n, []);
        }
      })().catch(() => undefined);
      t.after(() => Promise.all([peer.close(), seller.close()]));
      const control = controlTo(t, peer, seller);
      for (let index = 0; index < sent; index++)
        noteExecution(peer, seller.id().toString());
      await assert.rejects(within(control.exchange({})), (error: unknown) => {
        const wait = sellerWaitMs(error);
        if (waits) assert.ok(wait !== undefined && wait > 55_000);
        else assert.equal(wait, undefined);
        return true;
      });
    },
  );

async function scriptedSeller(
  t: TestContext,
  connections: readonly { answers: number; code: bigint; reason: string }[],
) {
  const seller = await endpoint(undefined, [CONTROL_ALPN]);
  const peer = await endpoint();
  let dialed = 0;
  void (async () => {
    for (;;) {
      const incoming = await seller.acceptNext();
      if (!incoming) return;
      const connection = await (await incoming.accept()).connect();
      const script = connections[dialed++] ?? connections.at(-1)!;
      void (async () => {
        for (let index = 0; index < script.answers; index++) {
          const { send } = await connection.acceptBi();
          await send.writeAll([...encodeControlFrame({ answered: dialed })]);
          await send.finish();
        }
        if (script.answers > 0) await connection.acceptBi();
        connection.close(script.code, [...Buffer.from(script.reason)]);
      })().catch(() => undefined);
    }
  })().catch(() => undefined);
  t.after(() => Promise.all([peer.close(), seller.close()]));
  return { peer, seller, dialed: () => dialed };
}

void test(
  'a seller that drops one connection after many questions is asked again, not taken as a limit',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const f = await scriptedSeller(t, [
      { answers: 0, code: 1n, reason: '' },
      { answers: 2, code: 1n, reason: '' },
    ]);
    const control = controlTo(t, f.peer, f.seller);
    for (let index = 0; index < 30; index++)
      noteExecution(f.peer, f.seller.id().toString());
    assert.deepEqual(await within(control.exchange({})), { answered: 2 });
    assert.equal(f.dialed(), 2);
  },
);

void test(
  'a reason on a connection that was already serving is not taken as a refusal',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const f = await scriptedSeller(t, [
      { answers: 1, code: 2n, reason: 'limit 40000' },
      { answers: 2, code: 1n, reason: '' },
    ]);
    const control = controlTo(t, f.peer, f.seller);
    assert.deepEqual(await within(control.exchange({})), { answered: 1 });
    assert.deepEqual(await within(control.exchange({})), { answered: 2 });
  },
);

void test('a buyer never believes a wait longer than one minute', () => {
  const waitFor = (reason: string) =>
    sellerWaitMs(controlRefusal(reason, {}, 'seller'));
  assert.equal(waitFor('closed by peer: limit 99999 (code 2)'), 60_000);
  assert.equal(waitFor('closed by peer: limit 100000 (code 2)'), undefined);
  assert.equal(waitFor('closed by peer: limit 23000 (code 2)'), 23_000);
});

for (const [chargedAtomic, credits] of [
  ['40', 1],
  ['0', 0],
] as const)
  void test(`an answer charged ${chargedAtomic} ${credits ? 'earns' : 'does not earn'} the higher limit`, async () => {
    let delivered = 0;
    const quota: ExecutionQuota = {
      admit: () => true,
      delivered: () => void delivered++,
    };
    const answer: unknown = { value: {}, bill: { chargedAtomic } };
    const { exchange } = meteredExecution(
      { exchange: async () => answer as never },
      quota,
      () => {},
    );
    await exchange({} as never, 'buyer', new AbortController().signal);
    assert.equal(delivered, credits);
  });
