import assert from 'node:assert/strict';
import test from 'node:test';

import { batchRequest } from '@gyblos/gateway/merchant-batch';

import { reconcile } from '../tooling/analytics-reconciliation/verify';
import { chain, now, pilot, through } from './support/analytics-channel';

void test('a watermark inside another request credits only the signed intervals of each owner', async () => {
  const p = pilot();
  const base = await p.direct();
  const [first, second] = await p.split();
  const request = { ...base, maxInFlight: 2, items: [second, first] };
  for (const [watermark, expected] of [
    [35, ['35', '0']],
    [70, ['35', '35']],
    [105, ['35', '70']],
    [121, ['51', '70']],
    [140, ['70', '70']],
  ] as const) {
    const report = await reconcile(
      { through, channels: [request] },
      now,
      (await chain(p.pin, watermark, false)).rpc,
    );
    const channel = report.channels[0]!;
    assert.equal(channel.approvedAtomic, '140');
    assert.equal(channel.settledAtomic, String(watermark));
    assert.deepEqual(
      channel.requests.map((r) => r.settledAtomic),
      expected,
    );
    assert.deepEqual(
      channel.requests.map((r) => r.ordinal),
      [2, 1],
    );
    assert.equal(channel.maxInFlight, 2);
  }
});

void test('the serial pilot stays strict and concurrent audits reject gaps, overlaps and excess slots', async () => {
  const p = pilot();
  const base = await p.direct();
  const items = await p.split();
  const reject = (row: object) =>
    assert.rejects(
      reconcile({ through, channels: [{ ...base, items, ...row }] }, now),
      /Evidence rejected/,
    );
  await reject({});
  await reject({ maxInFlight: 1 });
  await reject({ maxInFlight: 0 });
  await reject({ maxInFlight: Number.MAX_SAFE_INTEGER });
  await reject({ maxInFlight: 2, items: await p.split(35, 104) });
  await reject({ maxInFlight: 2, items: await p.split(35, 106) });
  const three = [...items, await p.pair(2, 140, 20)];
  await reject({
    maxInFlight: 2,
    items: three,
    expected: 3,
    voucher: await p.voucher(210),
  });
  const cut = await p.merchant();
  await assert.rejects(
    reconcile({ through, channels: [{ ...cut, maxInFlight: 2 }] }, now),
    /Evidence rejected/,
  );
});

void test('managed interleaved lines reconcile by execution link, even with a shared native buyer', async () => {
  const p = pilot();
  const base = await p.native();
  const pair = await p.split();
  const items = base.items.map((row, i) => ({
    ...row,
    receipt: pair[i],
    capture: { ...row.capture, cumulative: i === 0 ? '140' : '105' },
  }));
  const input = { through, channels: [{ ...base, maxInFlight: 2, items }] };
  const result = await reconcile(
    input,
    now,
    (await chain(p.pin, 105, false)).rpc,
  );
  assert.equal(result.statement?.approvedAtomic, 140);
  assert.equal(result.statement?.settledAtomic, 105);
  assert.equal(result.statement?.requests, 2);
  assert.deepEqual(
    result.channels[0]?.requests.map((row) => row.settledAtomic),
    ['35', '70'],
  );
  items[0]!.capture.cumulative = '70';
  await assert.rejects(reconcile(input, now), /Evidence rejected/);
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
