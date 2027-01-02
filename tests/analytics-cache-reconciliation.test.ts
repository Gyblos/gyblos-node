import assert from 'node:assert/strict';
import test from 'node:test';

import { captureTotals } from '@gyblos/gateway/reconciliation';

import { reconcile } from '../tooling/analytics-reconciliation/verify';
import { now, pilot, through } from './support/analytics-channel';

void test('discounted signed cache reads reconcile at gross and retail rates, bound to the request', async () => {
  const p = pilot();
  const source = await p.native(1);
  const item = source.items[0]!;
  const receipt = await p.pair(0, 0, 0, false, {
    tokens: 2,
    rate: '0',
    amount: 56,
  });
  const pin = {
    ...source.pin,
    prices: { ...source.pin.prices, cachedInputAtomicPerMtok: '0' },
  };
  const capture = {
    ...item.capture,
    cachedInputRate: '0',
    cachedInputTokens: 2,
    approved: '56',
    cumulative: '56',
    cost: 57,
  };
  const voucher = await p.voucher(56);
  const channel = {
    ...source,
    pin,
    voucher,
    items: [{ ...item, receipt, capture }],
  };
  const report = await reconcile({ through, channels: [channel] }, now);
  assert.equal(report.channels[0]?.approvedAtomic, '56');
  assert.equal(report.channels[0]?.capturedMicros, 57);
  assert.equal(report.channels[0]?.requests[0]?.cachedInputTokens, 2);
  assert.equal(report.statement, null);
  for (const change of [
    { cachedInputTokens: 1 },
    { cachedInputRate: null },
    { cachedInputRate: '1' },
    { cost: 58 },
  ])
    await assert.rejects(
      reconcile(
        {
          through,
          channels: [
            {
              ...channel,
              items: [{ ...item, receipt, capture: { ...capture, ...change } }],
            },
          ],
        },
        now,
      ),
      /Evidence rejected/,
    );
});

void test('an equal-price signed read cannot be silently replaced by another cache count or rate', async () => {
  const p = pilot();
  const base = await p.native(1);
  const item = base.items[0]!;
  const receipt = await p.pair(0, 0, 0, false, { tokens: 1, amount: 70 });
  const check = (fields: object) =>
    reconcile(
      {
        through,
        channels: [
          {
            ...base,
            items: [
              { ...item, receipt, capture: { ...item.capture, ...fields } },
            ],
          },
        ],
      },
      now,
    );
  await check({ cachedInputTokens: 1 });
  for (const data of [
    {},
    { cachedInputTokens: 0 },
    { cachedInputTokens: 2 },
    { cachedInputTokens: 3 },
    { cachedInputTokens: 1, cachedInputRate: item.capture.inputRate },
  ])
    await assert.rejects(check(data), /Evidence rejected/);
  const direct = await p.direct();
  const changed = {
    ...direct.pin,
    prices: {
      ...direct.pin.prices,
      cachedInputAtomicPerMtok: direct.pin.prices.inputAtomicPerMtok,
    },
  };
  await assert.rejects(
    reconcile({ through, channels: [{ ...direct, pin: changed }] }, now),
    /Evidence rejected/,
  );
});

void test('daily evidence distinguishes an unreported read from a measured zero at unchanged price', async () => {
  const p = pilot();
  const capture = (await p.native(1)).items[0]!.capture;
  const digest = async (change: object) =>
    (await captureTotals([{ ...capture, ...change }], through)).fingerprint;
  const none = await digest({});
  assert.equal(
    none,
    await digest({ cachedInputTokens: null, cachedInputRate: null }),
  );
  assert.notEqual(none, await digest({ cachedInputTokens: 0 }));
  assert.notEqual(
    await digest({ cachedInputTokens: 0 }),
    await digest({ cachedInputTokens: 1 }),
  );
  assert.notEqual(none, await digest({ cachedInputRate: capture.inputRate }));
});
