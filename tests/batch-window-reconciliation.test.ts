import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { createBuyerBatchSession } from '@gyblos/node/batch-buyer';
import { createSellerBatchSession } from '@gyblos/node/batch-seller';
import {
  acceptedKeyCharge,
  createBatchBuyer,
  finalizedKeyCharge,
  finalizedRequestCharge,
  inspectBatchSession,
  renewBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { batchLoopback } from './support/batch-loopback';
import { sessionRig } from './support/batch-session';
import { blockIntent } from './support/session-block-intent';

async function interrupted(
  t: TestContext,
  terminal: boolean,
  accepted: boolean,
  first = false,
  liveBuyer: boolean | 'missingDigest' = false,
) {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const rig = await sessionRig({ maxInFlight: first ? 3 : 2 });
  cleanup.defer(() => rm(rig.root, { recursive: true, force: true }));
  cleanup.defer(rig.dispose);
  const { terms, buyer, now } = rig;
  const seller = rig.seller();
  const peer = terms.buyerNodeId;
  const a = rig.request(1);
  const b = rig.request(2);
  await rig.open();
  for (const request of first ? [a, b, rig.request(3)] : [a, b]) {
    const missing = liveBuyer === 'missingDigest' && request === b;
    const digest = missing ? undefined : request.requestDigest;
    await buyer.beginBlocks(request, digest);
    await seller.reserveBlocks(request, peer);
  }
  const prefixes = first
    ? [blockIntent(b, 0, '60')]
    : [blockIntent(a, 0, '20'), blockIntent(b, 0, '40', false, '20')];
  for (const prefix of prefixes) {
    await seller.checkpoint(prefix);
    const voucher = await buyer.approveBlock(prefix, prefix.bill.chargedAtomic);
    await seller.acceptBlock(prefix, voucher, peer);
    await buyer.acknowledgeBlock(prefix);
  }
  const next = first
    ? blockIntent(a, 0, '8', terminal, '60')
    : blockIntent(a, 1, '28', terminal, '40');
  await seller.checkpoint(next);
  const voucher = await buyer.approveBlock(next, next.bill.chargedAtomic);
  if (accepted) await seller.acceptBlock(next, voucher, peer);
  assert.equal(buyer.snapshot().cumulativeAtomic, '68');
  assert.equal(buyer.snapshot().reservedAtomic, first ? '532' : '332');
  if (!accepted) {
    assert.equal(seller.snapshot().cumulativeAtomic, '60');
    assert.equal(seller.snapshot().reservedAtomic, first ? '540' : '340');
  }
  if (!liveBuyer) await buyer.dispose();
  await rig.restart();
  const client = liveBuyer ? buyer : await createBatchBuyer(rig.buyerOptions);
  if (!liveBuyer) cleanup.defer(() => client.dispose());
  const host = rig.seller();
  const replay = t.mock.method(host, 'resumeBlock');
  const service = createSellerBatchSession({
    session: host,
    terms,
    now,
    offers: () => assert.fail('recovery cannot run inference'),
  });
  const wire = await batchLoopback(service, terms, true);
  cleanup.defer(() => wire.close());
  const undelivered: string[] = [];
  const session = createBuyerBatchSession({
    ...wire,
    terms,
    now,
    buyer: client,
    meterFor: () => assert.fail('recovery cannot recount inference'),
    unresolved: async () => false,
    verify: async () => {},
    observe: rig.sellerOptions.observe,
    onUndelivered: (id) => undelivered.push(id),
  });
  cleanup.defer(async () => {
    await session.disconnect();
    await session.settled();
  });
  const channelId = voucher.channelId;
  const scope = {
    payer: terms.buyer,
    network: terms.network,
    mint: terms.mint,
  };
  const sellerNodeId = terms.sellerNodeId;
  const key = (request: typeof a) => ({
    ...request,
    sellerNodeId,
    executionDigest: request.requestDigest,
  });
  const liveCharge = (request: typeof a) =>
    acceptedKeyCharge(rig.buyerOptions.paths, key(request), scope, peer);
  const keyCharge = (request: typeof a, observed?: string) =>
    finalizedKeyCharge(
      rig.buyerOptions.paths,
      key(request),
      scope,
      peer,
      async () =>
        observed
          ? {
              channelId,
              chargedAtomic: observed,
              refundedAtomic: String(
                BigInt(terms.depositAtomic) - BigInt(observed),
              ),
              transaction: 'synthetic',
            }
          : assert.fail('missing final settlement'),
    );
  const requestCharge = (requestId: string) =>
    finalizedRequestCharge(
      rig.buyerOptions.paths,
      'http://127.0.0.1:9',
      { channelId, sellerNodeId, requestId, baseAtomic: '0' },
      {
        ...scope,
        version: BUYER_API.VERSION,
        model: 'synthetic',
        maxAtomic: '1000',
        maxTokens: 10,
        policyId: '1'.repeat(32),
      },
    );
  assert.deepEqual(await client.recoverBlockApproval(), {
    intent: next,
    voucher,
  });
  assert.equal(
    client.acceptedBill?.(b.requestId)?.chargedAtomic,
    liveBuyer ? undefined : first ? '60' : '40',
  );
  return {
    rig,
    session,
    client,
    host,
    replay,
    undelivered,
    a,
    b,
    voucher,
    liveCharge,
    keyCharge,
    requestCharge,
  };
}

void test('a hidden terminal lost before acceptance settles only the two verified prefixes after restart', async (t) => {
  const {
    rig,
    session,
    client,
    host,
    replay,
    undelivered,
    a,
    b,
    voucher,
    keyCharge,
    requestCharge,
  } = await interrupted(t, true, false);
  assert.equal(await session.recoverApproval(), true);
  assert.deepEqual(undelivered, [rig.terms.sellerNodeId]);
  assert.equal(replay.mock.callCount(), 0);
  for (const journal of [client, host]) {
    assert.equal(journal.snapshot().state, SESSION_STATES.CLOSED);
    assert.equal(journal.snapshot().channelId, voucher.channelId);
    assert.equal(journal.snapshot().reservedAtomic, '0');
  }
  const settled = await client.reconcile(rig.sellerOptions.observe);
  assert.ok(settled);
  assert.equal(settled.chargedAtomic, '60');
  assert.equal(settled.refundedAtomic, '940');
  assert.deepEqual(
    {
      keys: await Promise.all([keyCharge(a), keyCharge(b)]),
      requests: await Promise.all(
        [a, b].map(({ requestId }) => requestCharge(requestId)),
      ),
      pending: client.pendingBlockRequest()?.requestId,
      recoveredAgain: await session.recoverApproval(),
    },
    {
      keys: ['20', '40'],
      requests: ['20', '40'].map((chargeAtomic) => ({
        chargeAtomic,
        transaction: settled.transaction,
      })),
      pending: undefined,
      recoveredAgain: false,
    },
  );
  assert.deepEqual(rig.calls, ['deposit', 'refund']);
});

void test('a seller already closed at the signed total before the buyer recorded its ACK', async (t) => {
  const { host, session, replay, a, b, keyCharge, requestCharge } =
    await interrupted(t, true, true);
  const settled = await host.close();
  assert.equal(await session.recoverApproval(), true);
  assert.equal(await session.recoverApproval(), false);
  assert.equal(replay.mock.callCount(), 0);
  for (const [request, charge] of [
    [a, '28'],
    [b, '40'],
  ] as const) {
    assert.equal(await keyCharge(request), charge);
    assert.deepEqual(await requestCharge(request.requestId), {
      chargeAtomic: charge,
      transaction: settled.transaction,
    });
  }
});

void test('a pending signature cannot hide an accepted sibling or justify an arbitrary split', async (t) => {
  const { a, b, liveCharge, keyCharge } = await interrupted(t, true, false);
  assert.equal(await liveCharge(a), undefined);
  assert.deepEqual(await liveCharge(b), { approvedAtomic: '40' });
  for (const request of [a, b]) {
    assert.equal(await keyCharge(request, '20'), undefined);
    assert.equal(await keyCharge(request, '64'), undefined);
    assert.equal(
      await keyCharge({ ...request, requestDigest: 'ff'.repeat(32) }, '60'),
      undefined,
    );
  }
});

for (const terminal of [true, false]) {
  void test(`a restarted window replays exactly the saved ${terminal ? 'acknowledged terminal' : 'ordinary prefix'} once`, async (t) => {
    const {
      rig,
      session,
      client,
      host,
      replay,
      undelivered,
      a,
      b,
      voucher,
      keyCharge,
    } = await interrupted(t, terminal, terminal);
    assert.equal(await session.recoverApproval(), true);
    assert.equal(await session.recoverApproval(), false);
    assert.deepEqual(undelivered, terminal ? [rig.terms.sellerNodeId] : []);
    assert.equal(replay.mock.callCount(), 1);
    assert.deepEqual(replay.mock.calls[0]?.arguments[0].voucher, voucher);
    assert.deepEqual(client.snapshot(), host.snapshot());
    assert.equal(client.snapshot().state, SESSION_STATES.OPEN);
    assert.equal(client.snapshot().reservedAtomic, '0');
    assert.equal(client.acceptedBill?.(a.requestId)?.chargedAtomic, '28');
    const settled = await session.close();
    assert.equal(settled.chargedAtomic, '68');
    assert.equal(settled.refundedAtomic, '932');
    assert.equal(await keyCharge(a), '28');
    assert.equal(await keyCharge(b), '40');
    assert.deepEqual(rig.calls, ['deposit', 'refund']);
  });
}

for (const [accepted, live] of [
  [false, false],
  [true, false],
  [false, true],
  [true, true],
] as const) {
  void test(`a closed window archives both journals after an interrupted terminal (accepted: ${accepted})${live ? ' with a live buyer' : ''}`, async (t) => {
    const f = await interrupted(t, true, accepted, false, live);
    const { session, client, host, rig, voucher, a, b } = f;
    if (accepted) await host.close();
    assert.equal(await session.recoverApproval(), true);
    const cuts = live ? [a.requestDigest, b.requestDigest] : [a.requestDigest];
    for (const request of [a, b]) {
      const charged = request === b ? '40' : accepted ? '28' : '20';
      assert.equal(await f.keyCharge(request), charged);
      const proof = await f.requestCharge(request.requestId);
      assert.equal(proof?.chargeAtomic, charged);
    }
    assert.equal(client.pendingBlockRequest(), undefined);
    assert.equal(await session.recoverApproval(), false);
    await session.disconnect();
    await session.settled();
    await client.dispose();
    await host.dispose();
    const paths = [rig.buyerOptions.paths, rig.sellerOptions.paths];
    const charged = accepted ? '68' : '60';
    const buyer = await createBatchBuyer(rig.buyerOptions);
    try {
      assert.equal(buyer.pendingBlockRequest(), undefined);
      assert.equal(await buyer.recoverBlockApproval(), undefined);
    } finally {
      await buyer.dispose();
    }
    const closed = await Promise.all(
      paths.map((path) => inspectBatchSession(path)),
    );
    assert.deepEqual(
      closed.map((item) => [
        item?.archivedProof,
        item?.recoverable,
        item?.pending,
      ]),
      [
        [true, false, false],
        [true, false, false],
      ],
    );
    assert.deepEqual(closed[0]?.interruptedQuestions, cuts);
    for (const path of paths) {
      await renewBatchSession({
        paths: path,
        terms: { ...rig.terms, expiresAt: rig.terms.expiresAt + 1 },
        expectedChannelId: voucher.channelId,
        now: rig.now,
        observe: rig.sellerOptions.observe,
      });
      const fresh = await inspectBatchSession(path);
      assert.equal(fresh?.priorSpentAtomic, charged);
      assert.equal(fresh?.pending, false);
      assert.equal(fresh?.recoverable, false);
      assert.equal(fresh?.snapshot.cumulativeAtomic, '0');
      assert.equal(fresh?.snapshot.reservedAtomic, '0');
    }
    assert.deepEqual(
      (await inspectBatchSession(paths[0]!))?.interruptedQuestions,
      cuts,
    );
    assert.deepEqual(rig.calls, ['deposit', 'refund']);
  });
}

void test('a sibling without a digest keeps the closed buyer under review', async (t) => {
  const f = await interrupted(t, true, true, false, 'missingDigest');
  await f.host.close();
  assert.equal(await f.session.recoverApproval(), true);
  assert.deepEqual(f.client.pendingBlockRequest(), f.a);
  const state = await inspectBatchSession(f.rig.buyerOptions.paths);
  assert.equal(state?.recoverable, true);
  assert.equal(state?.archivedProof, undefined);
});

void test('a legacy channel missing the interrupted question stays under review when closed', async (t) => {
  const rig = await sessionRig();
  t.after(async () => {
    await rig.dispose();
    await rm(rig.root, { recursive: true, force: true });
  });
  await rig.open();
  const request = rig.request(1);
  await rig.buyer.beginBlocks(request);
  await rig.seller().reserveBlocks(request, rig.terms.buyerNodeId);
  const intent = blockIntent(request, 0, '8', true);
  await rig.seller().checkpoint(intent);
  await rig.buyer.approveBlock(intent, '8');
  await rig.restart();
  await rig.seller().close();
  await rig.buyer.reconcile(rig.sellerOptions.observe);
  assert.equal(
    (await inspectBatchSession(rig.buyerOptions.paths))?.recoverable,
    true,
  );
  assert.deepEqual(rig.buyer.pendingBlockRequest(), request);
  assert.equal(await rig.buyer.recoverBlockApproval(), undefined);
});

void test('only a sibling paid when the first terminal never reached the seller', async (t) => {
  const { rig, session, a, b, keyCharge } = await interrupted(
    t,
    true,
    false,
    true,
  );
  assert.equal(await session.recoverApproval(), true);
  assert.equal(await keyCharge(a), '0');
  assert.equal(await keyCharge(b), '60');
  const stored = await inspectBatchSession(rig.buyerOptions.paths);
  assert.equal(stored?.interruptedQuestions, undefined);
  assert.equal(stored?.archivedProof, true);
});
