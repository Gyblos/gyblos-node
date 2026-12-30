import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { test } from 'node:test';

import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { BatchClientError } from '@gyblos/transport-iroh/batch-client';

import { batchDeferred } from '../support/batch-deferred';
import { sessionRig } from '../support/batch-session';
import { blockIntent } from '../support/session-block-intent';
import { burstProof, traceLaunch } from './channel-burst-proof';

const canary = 'PRIVATE-CANARY';
const offer = (index: number) => ({
  offer: { requestId: canary + String(index), maxAtomic: '1200' },
});
const snapshot = (approved: number, held: number) => ({
  cumulativeAtomic: String(approved),
  reservedAtomic: String(held),
});
const timeout = new BatchClientError(PAID_EXECUTION_CODES.TIMEOUT, true);
const block = (id: string, terminal = false) => ({
  index: terminal ? 1 : 0,
  terminal,
  bill: { requestId: id, chargedAtomic: terminal ? '1016' : '1008' },
});
async function prefix(proof: ReturnType<typeof burstProof>, id: string) {
  const intent = block(id);
  for (const stage of [
    'beginBlocks',
    'reserveBlocks',
    'checkpoint',
    'approveBlock',
    'acceptBlock',
    'acknowledgeBlock',
  ] as const)
    await proof.observe(stage, intent, Promise.resolve(canary));
}

void test('C03 balanced totals cannot cover a swapped variable-length bill or a missing terminal ACK', async () => {
  const quotes = [offer(0), offer(1)];
  const proof = burstProof(quotes.slice(0, 1));
  proof.register(quotes[1]!);
  const expected = [312, 1016];
  const results = expected.map(() => ({
    status: 'fulfilled' as const,
    value: undefined,
  }));
  const check = (amounts: number[]) =>
    proof.report(results, 0, snapshot(1328, 0), snapshot(1328, 0), amounts)
      .matches;
  const intents = quotes.map(({ offer: { requestId } }, index) => ({
    index: 0,
    terminal: true,
    bill: { requestId, chargedAtomic: String(expected[index]) },
  }));
  for (const intent of intents)
    for (const stage of [
      'beginBlocks',
      'reserveBlocks',
      'checkpoint',
      'approveBlock',
      'acceptBlock',
    ] as const)
      await proof.observe(stage, intent, Promise.resolve());
  await proof.observe('acknowledgeBlock', intents[0]!, Promise.resolve());
  assert.equal(check(expected), false);
  await proof.observe('acknowledgeBlock', intents[1]!, Promise.resolve());
  assert.equal(check(expected), true);
  assert.equal(check([...expected].reverse()), false);
  assert.equal(check(expected.slice(1)), false);
  proof.register(quotes[1]!);
  assert.equal(check(expected), false);
});

void test('C03 distinguishes persisted terminal signatures from missing ACKs and released prefixes', async () => {
  const quotes = [offer(0), offer(1), offer(2)];
  const proof = burstProof(quotes);
  for (const {
    offer: { requestId: id },
  } of quotes)
    await prefix(proof, id);
  for (const i of [0, 1]) {
    const intent = block(quotes[i]!.offer.requestId, true);
    await proof.observe('checkpoint', intent, Promise.resolve());
    await proof.observe('approveBlock', intent, Promise.resolve(canary));
    if (i) await proof.observe('acceptBlock', intent, Promise.resolve());
  }
  const last = quotes[2]!.offer.requestId;
  const busy = new BatchChannelError(SESSION_CODES.BUSY);
  const rejected = Promise.reject(busy);
  assert.equal(
    proof.observe('checkpoint', block(last, true), rejected),
    rejected,
  );
  await assert.rejects(rejected, (e) => e === busy);
  await proof.observe('stopAtPrefix', block(last), Promise.resolve());
  for (const {
    offer: { requestId: id },
  } of quotes)
    await proof.observe('releaseBlocks', id, Promise.resolve());
  const data = proof.report(
    [timeout, timeout, busy].map((reason) => ({ status: 'rejected', reason })),
    1016,
    snapshot(4056, 368),
    snapshot(4048, 192),
  );
  assert.equal(data.matches, true);
  assert.equal(data.groups.length, 3);
  assert.deepEqual(
    data.groups.map((row) => [
      row.signed,
      row.accepted,
      row.acknowledged,
      row.buyerReserved,
      row.sellerReserved,
    ]),
    [
      [1016, 1008, 1008, 184, 192],
      [1016, 1016, 1008, 184, 0],
      [1008, 1008, 1008, 0, 0],
    ],
  );
  assert.equal(data.groups[2]?.failed?.stage, 'checkpoint');
  assert.equal(data.groups[2]?.failed?.code, SESSION_CODES.BUSY);
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE/);
});

void test('C03 counts preflight and unsent errors separately from failed seller reservations and unanswered holds', async () => {
  const quotes = Array.from({ length: 6 }, (_, i) => offer(i));
  const proof = burstProof(quotes);
  for (const {
    offer: { requestId: id },
  } of quotes.slice(1))
    await proof.observe('beginBlocks', id, Promise.resolve());
  await proof.observe(
    'releaseDeclined',
    quotes[1]!.offer.requestId,
    Promise.resolve(),
  );
  await assert.rejects(
    proof.observe(
      'reserveBlocks',
      quotes[2]!.offer.requestId,
      Promise.reject(new Error(canary)),
    ),
  );
  const reports = quotes.map((_, i) =>
    i === 1
      ? new BatchClientError(PAID_EXECUTION_CODES.TIMEOUT, false)
      : timeout,
  );
  const data = proof.report(
    reports.map((reason) => ({ status: 'rejected', reason })),
    0,
    snapshot(0, 4800),
    snapshot(0, 0),
  );
  assert.equal(data.matches, true);
  assert.equal(data.groups[0]?.buyerHold, false);
  assert.equal(data.groups[1]?.transport, 'unsent');
  assert.equal(data.groups[1]?.buyerReserved, 0);
  assert.equal(data.groups[2]?.failed?.stage, 'reserveBlocks');
  assert.equal(data.groups[3]?.count, 3);
  assert.equal(data.groups[3]?.buyerReserved, 1200);
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE/);
});

void test('C03 uncertain signing and late release do not masquerade as a balanced burst', async () => {
  const quote = offer(1);
  const id = quote.offer.requestId;
  const proof = burstProof([quote]);
  await prefix(proof, id);
  await proof.observe('checkpoint', block(id, true), Promise.resolve());
  await assert.rejects(
    proof.observe(
      'approveBlock',
      block(id, true),
      Promise.reject(new Error(canary)),
    ),
  );
  const release = batchDeferred<void>();
  void proof.observe('releaseBlocks', id, release.promise);
  const data = proof.report(
    [{ status: 'rejected', reason: new Error(canary) }],
    0,
    snapshot(1016, 184),
    snapshot(1008, 192),
  );
  release.resolve();
  await release.promise;
  assert.equal(data.matches, false);
  assert.equal(data.groups[0]?.uncertain, true);
  assert.deepEqual(data.groups[0]?.pending, ['releaseBlocks']);
  assert.equal(data.buyer.approvedGap, 8);
  assert.equal(data.buyer.reservedGap, -8);
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE/);
});

void test('C03 captures an eight-unit unfinished terminal at the real ports and restores them between bursts', async (t) => {
  const rig = await sessionRig({ maxInFlight: 2, depositAtomic: '10000' });
  t.after(() => rig.dispose());
  const seller = rig.seller();
  const buyer = rig.buyer;
  const peer = rig.terms.buyerNodeId;
  await seller.open(await buyer.open(undefined, true));
  const original = buyer.approveBlock;
  for (const index of [0, 1]) {
    const request = rig.request(index + 1, '1200');
    const trace = traceLaunch(rig, [{ offer: request }]);
    const base = 1016 * index;
    try {
      await buyer.beginBlocks(request);
      await seller.reserveBlocks(request, peer);
      const early = blockIntent(request, 0, '1008', false, String(base));
      await seller.checkpoint(early);
      await seller.acceptBlock(
        early,
        await buyer.approveBlock(early, '1008'),
        peer,
      );
      await buyer.acknowledgeBlock(early);
      const last = blockIntent(request, 1, '1016', true, String(base));
      await seller.checkpoint(last);
      const voucher = await buyer.approveBlock(last, '1016');
      if (!index) {
        await seller.acceptBlock(last, voucher, peer);
        await buyer.acknowledgeBlock(last);
      }
      await seller.releaseBlocks(request.requestId);
    } finally {
      trace.restore();
    }
    assert.equal(buyer.approveBlock, original);
    const data = trace.report(
      [
        index
          ? { status: 'rejected', reason: timeout }
          : { status: 'fulfilled', value: canary },
      ],
      base,
      buyer.snapshot(),
      seller.snapshot(),
    );
    assert.equal(data.matches, true);
    assert.equal(data.groups[0]?.buyerReserved, index * 184);
    assert.equal(data.groups[0]?.sellerReserved, index * 192);
    assert.equal(trace.stages().checkpoint.completed, 2);
    assert.ok(!JSON.stringify(data).includes(request.requestId));
  }
});

void test('H150 one durable release is attributed to each independent unsigned failure', async () => {
  await using cleanup = new AsyncDisposableStack();
  const rig = await sessionRig({ maxInFlight: 3 });
  cleanup.defer(() => rm(rig.root, { recursive: true, force: true }));
  cleanup.defer(rig.dispose);
  const { buyer, terms } = rig;
  const seller = rig.seller();
  const before = buyer.releaseDeclinedTogether;
  assert.ok(before);
  const requests = [1, 2, 3].map((id) => rig.request(id, String(id * 100)));
  await rig.open();
  const trace = traceLaunch(
    rig,
    requests.map((offer) => ({ offer })),
  );
  try {
    for (const row of requests) {
      await buyer.beginBlocks(row);
      await seller.reserveBlocks(row, terms.buyerNodeId);
    }
    for (const row of requests)
      assert.equal(await seller.releaseUnbilled?.(row.requestId), true);
    const proofs = requests.map((request) => {
      const releasedDigest = seller.absentRequest?.(
        request.requestId,
      )?.releasedDigest;
      assert.ok(releasedDigest);
      return {
        request,
        snapshot: seller.snapshot(),
        absentRequestId: request.requestId,
        releasedDigest,
      };
    });
    await buyer.releaseDeclinedTogether?.(proofs);
    const report = trace.report(
      requests.map(() => ({ status: 'rejected' as const, reason: timeout })),
      0,
      buyer.snapshot(),
      seller.snapshot(),
    );
    assert.equal(report.matches, true);
    assert.equal(report.groups.length, 1);
    assert.equal(report.groups[0]?.count, 3);
    assert.equal(report.groups[0]?.buyerDecline, true);
    assert.equal(report.buyer.reserved, 0);
    assert.equal(report.seller.reserved, 0);
  } finally {
    trace.restore();
  }
  assert.equal(buyer.releaseDeclinedTogether, before);
});
