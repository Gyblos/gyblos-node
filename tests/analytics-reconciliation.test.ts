import assert from 'node:assert/strict';
import test from 'node:test';

import { reconcile } from '../tooling/analytics-reconciliation/verify';
import { chain, now, pilot, through } from './support/analytics-channel';
import { fakeChainRpc } from './support/metrics-collector-chain';

void test('one paid Iroh slot verifies bilateral usage, independent authorizer and finalized seller payout without a Gateway account', async () => {
  const p = pilot();
  const channel = await p.direct();
  const report = await reconcile(
    { through, channels: [channel] },
    now,
    chain(p.pin).rpc,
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
  const active = (await reconcile(batch, now, chain(p.pin, 70, false).rpc))
    .channels[0]!;
  assert.equal(active.pendingAtomic, '70');
  assert.equal(active.payout, 'pending');
  assert.deepEqual(
    active.requests.map((row) => row.settledAtomic),
    ['70', '0'],
  );
  const diverted = (
    await reconcile(batch, now, chain(p.pin, 140, true, false).rpc)
  ).channels[0]!;
  assert.equal(diverted.payout, 'mismatch');
  assert.equal(diverted.sellerReceivedAtomic, '0');
  assert.equal(diverted.settledAtomic, '140');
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
  const { events, rpc } = chain(p.pin);
  const missing = fakeChainRpc(events.slice(0, -1)).rpc;
  await assert.rejects(reconcile(batch, now, missing), /Finality unavailable/);
  await assert.rejects(
    reconcile(batch, now, chain({ ...p.pin, payTo: p.pin.owner }).rpc),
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
    reconcile(batch, now, chain(p.pin, 141).rpc),
    /Finality unavailable/,
  );
});

void test('Gateway batch lines reconcile distinct USD credit charges, incremental USDC and a single signed cumulative voucher', async () => {
  const p = pilot();
  const channel = await p.merchant();
  const sum = Number(channel.voucher.maxClaimableAmount);
  const batch = { through, channels: [channel] };
  const report = await reconcile(batch, now, chain(p.pin, sum).rpc);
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
