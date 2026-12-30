import assert from 'node:assert/strict';
import test from 'node:test';

import { batchRequest } from '@gyblos/gateway/merchant-batch';

import { reconcile } from '../tooling/analytics-reconciliation/verify';
import { chain, now, pilot, through } from './support/analytics-channel';
import { day } from './support/analytics-market';
import { fakeChainRpc } from './support/metrics-collector-chain';
import { receiptAddress } from './support/receipt-v2';

void test('one paid Iroh slot verifies bilateral usage, independent authorizer and finalized seller payout without a Gateway account', async () => {
  const p = pilot();
  const channel = await p.direct();
  const report = await reconcile(
    { through, channels: [channel] },
    now,
    (await chain(p.pin)).rpc,
  );
  const run = report.channels[0]!;
  assert.equal(run.approvedAtomic, '140');
  assert.equal(run.settledAtomic, '140');
  assert.equal(run.sellerReceivedAtomic, '134');
  assert.equal(run.refundedAtomic, '9860');
  assert.equal(run.pendingAtomic, '0');
  assert.equal(run.payout, 'matched');
  assert.deepEqual(
    run.requests.map((row) => [
      row.ordinal,
      row.input,
      row.output,
      row.approvedAtomic,
      row.settledAtomic,
    ]),
    [
      [2, 2, 8, '70', '70'],
      [1, 2, 8, '70', '70'],
    ],
  );
  assert.deepEqual(run.firstTokenMs, { p50: 10, p90: 10, p95: 10 });
  assert.deepEqual(run.totalMs, { p50: 40, p90: 40, p95: 40 });
  assert.equal(report.statement, null);
  assert.equal(run.capturedMicros, null);
  for (const secret of [
    ...Object.values(p.pin).filter((x) => typeof x === 'string'),
    channel.items[0]!.seller.signature,
    channel.voucher.signature,
  ])
    assert.ok(!JSON.stringify(report).includes(secret));
});

void test('offline signatures never stand in for settlement, a partial watermark covers only its own interval and a diversion fails payout', async () => {
  const p = pilot();
  const batch = { through, channels: [await p.direct()] };
  const offline = (await reconcile(batch, now)).channels[0]!;
  assert.equal(offline.approvedAtomic, '140');
  assert.equal(offline.settledAtomic, null);
  assert.equal(offline.pendingAtomic, null);
  assert.equal(offline.payout, 'unverified');
  const active = (
    await reconcile(batch, now, (await chain(p.pin, 70, false)).rpc)
  ).channels[0]!;
  assert.equal(active.pendingAtomic, '70');
  assert.equal(active.payout, 'pending');
  assert.deepEqual(
    active.requests.map((row) => row.settledAtomic),
    ['70', '0'],
  );
  const diverted = (
    await reconcile(batch, now, (await chain(p.pin, 140, true, false)).rpc)
  ).channels[0]!;
  assert.equal(diverted.payout, 'mismatch');
  assert.equal(diverted.sellerReceivedAtomic, '0');
  assert.equal(diverted.settledAtomic, '140');
});

void test('an unrelated token credit cannot stand in for the payment released by the channel escrow', async () => {
  const p = pilot();
  const batch = { through, channels: [await p.direct()] };
  const shifted = await chain(p.pin, 140, true, false, {
    externalCredit: true,
  });
  const report = await reconcile(batch, now, shifted.rpc);
  assert.equal(report.channels[0]?.payout, 'mismatch');
  assert.equal(report.channels[0]?.sellerReceivedAtomic, '0');
});

void test('release instructions from a different top-level call are inconclusive', async () => {
  const p = pilot();
  const batch = { through, channels: [await p.direct()] };
  await assert.rejects(
    reconcile(
      batch,
      now,
      (await chain(p.pin, 140, true, true, { wrongInstruction: true })).rpc,
    ),
    /Finality unavailable/,
  );
});

void test('a distribution that deallocates the account is conclusive without a later reclaim', async () => {
  const p = pilot();
  const batch = { through, channels: [await p.direct()] };
  const closed = await chain(p.pin, 140, true, true, { closure: 'immediate' });
  assert.equal(
    (await reconcile(batch, now, closed.rpc)).channels[0]?.payout,
    'matched',
  );
  const retained = await chain(p.pin, 140, true, true, { closure: 'retained' });
  const noProof = { ...retained.rpc, accounts: async () => [null] };
  await assert.rejects(reconcile(batch, now, noProof), /Finality unavailable/);
});

void test('a retained distributed account requires the payout watermark to agree with the finalized distribution', async () => {
  const p = pilot();
  const batch = { through, channels: [await p.direct()] };
  const retained = async (payout: number) =>
    (await chain(p.pin, 140, true, true, { closure: 'retained', payout })).rpc;
  assert.equal(
    (await reconcile(batch, now, await retained(140))).channels[0]?.payout,
    'matched',
  );
  for (const amount of [0, 70])
    await assert.rejects(
      reconcile(batch, now, await retained(amount)),
      /Finality unavailable/,
    );
});

void test('a missing, stale, malformed or cross-bound proof can never pass as a paid pilot', async () => {
  const p = pilot();
  const source = await p.direct();
  const { pin, items } = source;
  const reject = (change: object) =>
    assert.rejects(
      reconcile({ through, channels: [{ ...source, ...change }] }, now),
      /Evidence rejected/,
    );
  await reject({ expected: 3 });
  await reject({ pin: { ...pin, seller: pin.buyer } });
  await reject({ pin: { ...pin, authorizer: pin.payTo } });
  await reject({ voucher: await p.voucher(70) });
  await reject({ items: [items[0], items[0]] });
  await reject({ items: [items[0], { seller: items[1]!.seller }] });
  await reject({ items: [items[0], await p.pair(0, 0, 0, true)] });
  await reject({ items: [items[0], await p.pair(0, 1)] });
  await reject({ items: [items[0], await p.pair(0, 0, 90)] });
  await reject({ arbitrary: 'private-canary' });
  items[0]!.seller.record.usage.outputTokens++;
  await reject({ items });
});

void test('a missing opening, wrong payee, duplicate channel, failed reader or settled excess cannot silently reconcile', async () => {
  const p = pilot();
  const channel = await p.direct();
  const batch = { through, channels: [channel] };
  const { events, rpc } = await chain(p.pin);
  const missing = fakeChainRpc(events.slice(0, -1)).rpc;
  await assert.rejects(reconcile(batch, now, missing), /Finality unavailable/);
  await assert.rejects(
    reconcile(batch, now, (await chain({ ...p.pin, payTo: p.pin.owner })).rpc),
    /Finality unavailable/,
  );
  await assert.rejects(
    reconcile({ through, channels: [channel, channel] }, now, rpc),
    /Evidence rejected/,
  );
  await assert.rejects(
    reconcile(batch, now, {
      ...rpc,
      accounts: async () => {
        throw Error('secret-url');
      },
    }),
    /^Error: Finality unavailable$/,
  );
  await assert.rejects(
    reconcile(batch, now, (await chain(p.pin, 141)).rpc),
    /Finality unavailable/,
  );
});

void test('top-ups do not increase usage and sealing without a new voucher retains the last signed watermark', async () => {
  const p = pilot();
  const channel = await p.direct();
  const batch = { through, channels: [channel] };
  const topped = await chain(p.pin, 140, true, true, {
    topUp: 2500,
    sealAtWatermark: true,
  });
  const entry = (await reconcile(batch, now, topped.rpc)).channels[0]!;
  assert.equal(entry.payout, 'matched');
  assert.equal(entry.depositAtomic, '10000');
  assert.equal(entry.approvedAtomic, '140');
  assert.equal(entry.sellerReceivedAtomic, '134');
  await assert.rejects(
    reconcile(
      batch,
      now,
      fakeChainRpc([topped.events[0]!, ...topped.events]).rpc,
    ),
    /Finality unavailable/,
  );
});
void test('an expected but absent settlement voucher cannot turn into a zero watermark on reclaim', async () => {
  const p = pilot();
  const batch = { through, channels: [await p.direct()] };
  await assert.rejects(
    reconcile(
      batch,
      now,
      (await chain(p.pin, 140, true, true, { missingVoucher: true })).rpc,
    ),
    /Finality unavailable/,
  );
});
void test('a contradictory payout watermark or changing finalized slots cannot support settlement', async () => {
  const p = pilot();
  const batch = { through, channels: [await p.direct()] };
  await assert.rejects(
    reconcile(
      batch,
      now,
      (await chain(p.pin, 70, false, true, { payout: 30 })).rpc,
    ),
    /Finality unavailable/,
  );
  const { rpc } = await chain(p.pin);
  let reads = 0;
  await assert.rejects(
    reconcile(batch, now, {
      ...rpc,
      async signatures(...args) {
        const signatures = await rpc.signatures(...args);
        return ++reads === 1
          ? signatures
          : signatures.map((row) => ({ ...row, slot: row.slot + 1 }));
      },
    }),
    /Finality unavailable/,
  );
});
void test('native managed Iroh requires the independent buyer link, dual signatures and a matching retail capture without inventing a batch', async () => {
  const p = pilot();
  const channel = await p.native();
  const batch = { through, channels: [channel] };
  const run = await reconcile(batch, now, (await chain(p.pin)).rpc);
  assert.equal(run.statement?.settledAtomic, 140);
  assert.equal(run.channels[0]?.requests[1]?.proof, 'bilateral');
  assert.ok(
    !JSON.stringify(run).includes(channel.items[0]!.link.managedRequestId),
  );
  const swap = {
    ...channel.items[0]!.link,
    managedRequestId: channel.items[1]!.capture.id,
  };
  const reject = (link: unknown) =>
    assert.rejects(
      reconcile(
        {
          through,
          channels: [
            {
              ...channel,
              items: [{ ...channel.items[0], link }, channel.items[1]],
            },
          ],
        },
        now,
      ),
      /Evidence rejected/,
    );
  await reject(swap);
  await reject({ ...channel.items[0]!.link, executionDigest: 'de'.repeat(32) });
  await reject({
    ...channel.items[0]!.link,
    requestId: channel.items[1]!.link.requestId,
  });
  await reject(null);
  channel.items[1]!.capture.cost++;
  await assert.rejects(reconcile(batch, now), /Evidence rejected/);
});

void test('only channels with eligible captures determine the daily statement even when another payout is pending or mismatched', async () => {
  const p = pilot();
  const earlier = pilot();
  earlier.pin.channel = receiptAddress(19);
  const current = await p.merchant(10);
  const previous = await earlier.merchant();
  for (const row of previous.items[0]!.captures)
    row.resolved = through - day - 1;
  const released = await chain(
    p.pin,
    Number(current.voucher.maxClaimableAmount),
  );
  const expected = await reconcile(
    { through, channels: [current] },
    now,
    released.rpc,
  );
  assert.equal(expected.statement?.distributed, true);
  for (const other of [
    await chain(earlier.pin, 0, false),
    await chain(
      earlier.pin,
      Number(previous.voucher.maxClaimableAmount),
      true,
      false,
    ),
  ]) {
    const select = (key: string | undefined) =>
      key === p.pin.channel ? released.rpc : other.rpc;
    const result = await reconcile(
      { through, channels: [previous, current] },
      now,
      {
        signatures: (address, options) =>
          select(address).signatures(address, options),
        accounts: (addresses) => select(addresses[0]).accounts(addresses),
        transaction: (id, encoding?: string) =>
          (released.events.some((event) => event.signature === id)
            ? released.rpc
            : other.rpc
          ).transaction(id, encoding),
      },
    );
    assert.notEqual(result.channels[0]?.payout, 'matched');
    assert.deepEqual(result.statement, expected.statement);
  }
});

void test('a merchant reservation must fit one shared deposit even when final charges are lower than the reserved ceiling', async () => {
  const p = pilot();
  const channel = await p.merchant();
  const entry = channel.items[0]!;
  const batch = { through, channels: [channel] };
  const maximum = Number(entry.invoice.bill.maxAtomic);
  const approved = Number(channel.voucher.maxClaimableAmount);
  assert.ok(maximum > approved);
  for (const row of entry.captures) row.deposit = String(maximum - 1);
  await assert.rejects(reconcile(batch, now), /Evidence rejected/);
  for (const row of entry.captures) row.deposit = String(maximum);
  assert.equal(
    (await reconcile(batch, now)).channels[0]?.approvedAtomic,
    String(approved),
  );
  entry.captures[0]!.deposit = String(maximum + 1);
  await assert.rejects(reconcile(batch, now), /Evidence rejected/);
});

void test('Gateway batch lines reconcile distinct USD credit charges, incremental USDC and a single signed cumulative voucher', async () => {
  const p = pilot();
  const channel = await p.merchant();
  const sum = Number(channel.voucher.maxClaimableAmount);
  const batch = { through, channels: [channel] };
  const report = await reconcile(batch, now, (await chain(p.pin, sum)).rpc);
  const run = report.channels[0]!;
  const rows = channel.items[0]!.captures;
  assert.equal(run.approvedAtomic, String(sum));
  assert.equal(run.capturedMicros, rows[0]!.cost * 2);
  assert.equal(run.requests.length, 2);
  assert.ok(
    run.requests.every(
      (row) =>
        row.proof === 'batch' && row.approvedAtomic === rows[0]!.approved,
    ),
  );
  assert.equal(run.firstTokenMs, null);
  assert.equal(report.statement?.requests, 2);
  assert.equal(report.statement?.settledAtomic, sum);
  assert.equal(report.statement?.approvedAtomic, sum);
  assert.equal(report.statement?.capturedMicros, run.capturedMicros);
  assert.equal((await reconcile(batch, now)).statement, null);
  assert.ok(!JSON.stringify(report).includes(rows[0]!.id));
  const reject = () =>
    assert.rejects(reconcile(batch, now), /Evidence rejected/);
  rows[0]!.cost++;
  await reject();
  rows[0]!.cost--;
  rows[0]!.input++;
  await reject();
  rows[0]!.input--;
  rows[0]!.batch = '12'.repeat(16);
  await reject();
});

void test('mixed invoices preserve the whole reservation but count only positive captures', async () => {
  const p = pilot();
  const channel = await p.merchant(2);
  const { manifest, invoice, captures } = channel.items[0]!;
  const original = Number(invoice.bill.chargedAtomic);
  const requestId = crypto.randomUUID();
  manifest.lines.push({
    requestId,
    requestDigest: '57'.repeat(32),
    maxAtomic: '99',
  });
  invoice.charges.push({ requestId, chargedAtomic: '0' });
  Object.assign(invoice.bill, batchRequest(manifest));
  for (const row of captures) row.batch = invoice.bill.requestId;
  const bundle = { through, channels: [channel] };
  const verified = await reconcile(
    bundle,
    now,
    (await chain(p.pin, original)).rpc,
  );
  assert.equal(verified.statement?.requests, 2);
  assert.equal(verified.statement?.approvedAtomic, original);
  assert.equal(verified.statement?.capturedMicros, captures[0]!.cost * 2);
  assert.equal(verified.channels[0]!.requests.length, 2);
  const rejects = () =>
    assert.rejects(reconcile(bundle, now), /Evidence rejected/);
  const reused = await pilot().merchant(1, [requestId]);
  for (const channels of [
    [channel, reused],
    [reused, channel],
  ])
    await assert.rejects(
      reconcile({ through, channels }, now),
      /Evidence rejected/,
    );
  const missing = captures.pop()!;
  await rejects();
  captures.push(missing, { ...missing, id: requestId });
  await rejects();
  captures.pop();
  for (const row of captures) row.deposit = '198';
  await rejects();
  for (const row of captures) row.deposit = '297';
  invoice.charges.at(-1)!.chargedAtomic = '1';
  await rejects();
});
