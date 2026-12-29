import assert from 'node:assert/strict';
import test from 'node:test';

import { report } from '@gyblos/gateway/analytics';
import {
  createBrowser,
  EVENT,
  VERSION,
  type Fact,
} from '@gyblos/sdk-analytics';

const day = 86400000;
const id = (n: number) =>
  '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const empty = {
  from: 0,
  until: 40 * day,
  batches: [],
  facts: [],
  calls: [],
  ledger: [],
};
const call = (n: number) => ({
  owner: id(n % 6),
  id: id(n),
  started: day,
  external: true,
  status: 'ok',
  stream: true,
  first: n,
  total: 200,
});
const credit = (n: number) => ({
  owner: id(n),
  seq: n + 1,
  ref: id(n),
  kind: 'topup',
  time: day,
  amount: 10000000,
  available: 10000000,
  held: 0,
});
void test('offline report deduplicates browser and server retries and emits aggregates only', async () => {
  const facts: Fact[] = [
    {
      version: VERSION,
      owner: id(0),
      operation: id(2),
      time: 100,
      name: EVENT.SESSION,
    },
  ];
  const batches: string[] = [];
  const ui = createBrowser({
    id: () => id(3),
    now: () => 100,
    consent: () => true,
    send: async (body) => {
      batches.push(body);
      return true;
    },
  });
  ui.track(EVENT.LOGIN, { provider: 'github' });
  await ui.flush();
  const input = {
    ...empty,
    batches: [...batches, ...batches].map((body) => ({ body, received: 100 })),
    facts: [...facts, ...facts],
  };
  const result = report(input);
  assert.equal(result?.clicks, 1);
  assert.equal(result?.sessions, 1);
  assert.ok(!JSON.stringify(result).includes(id(0)));
  assert.equal(
    report({ ...input, facts: [...facts, { ...facts[0], owner: id(2) }] }),
    null,
  );
  assert.equal(report({ ...input, headers: 'canary' }), null);
});
void test('nearest rank uses only successful measured streams and exposes missing samples', () => {
  const calls = Array.from({ length: 100 }, (_, i) => call(i + 1));
  const result = report({
    ...empty,
    calls: [
      ...calls,
      { ...call(101), status: 'interrupted' },
      { ...call(102), first: null },
      { ...call(103), stream: false, first: null },
      call(1),
    ],
  });
  assert.deepEqual(result?.legacyFirstDelta, {
    eligible: 101,
    samples: 100,
    p50: 50,
    p90: 90,
    p95: 95,
    p99: 99,
  });
  assert.equal(result?.interrupted, 1);
  assert.equal(report(empty)?.legacyFirstDelta.p99, null);
  assert.equal(report({ ...empty, calls: [call(0)] })?.legacyFirstDelta.p50, 0);
  assert.equal(
    report({ ...empty, calls: [call(1), { ...call(1), first: 0 }] }),
    null,
  );
});
void test('full windows exclude immature accounts and playground activity', () => {
  const facts = Array.from({ length: 11 }, (_, i) => ({
    owner: id(i),
    operation: id(i),
    name: EVENT.SIGNUP,
    time: i === 10 ? 39 * day : 0,
    version: VERSION,
  }));
  const calls = [
    ...Array.from({ length: 6 }, (_, n) => call(n)),
    { ...call(7), owner: id(7), external: false },
    { ...call(8), owner: id(8), started: 7 * day },
  ];
  const result = report({
    ...empty,
    facts,
    calls,
    ledger: [credit(0), credit(1), credit(2)],
  });
  assert.deepEqual(result?.activation7d, {
    converted: 6,
    eligible: 10,
    rate: 0.6,
  });
  assert.deepEqual(result?.paid30d, { converted: 3, eligible: 10, rate: 0.3 });
  assert.deepEqual(result?.retentionD1, {
    converted: 6,
    eligible: 10,
    rate: 0.6,
  });
  assert.equal(report(empty)?.paid30d.rate, null);
});
void test('ledger replay separates held and spent, rejects inconsistent balances', () => {
  const top = credit(0);
  const hold = {
    ...top,
    seq: 2,
    kind: 'hold',
    ref: id(2),
    amount: 2000000,
    available: 8000000,
    held: 2000000,
  };
  const capture = {
    ...hold,
    seq: 3,
    kind: 'capture',
    amount: 1250000,
    available: 8750000,
    held: 0,
  };
  const pending = {
    ...hold,
    seq: 4,
    ref: id(4),
    amount: 500000,
    available: 8250000,
    held: 500000,
  };
  const release = {
    ...pending,
    seq: 5,
    kind: 'release',
    available: 8750000,
    held: 0,
  };
  const ledger = [top, hold, capture, top, pending];
  assert.deepEqual(report({ ...empty, ledger })?.usdMicros, {
    credited: 10000000,
    captured: 1250000,
    available: 8250000,
    held: 500000,
    orders: 1,
    payers: 1,
  });
  assert.equal(
    report({ ...empty, ledger: [...ledger, release] })?.usdMicros.available,
    8750000,
  );
  assert.equal(
    report({ ...empty, ledger: [...ledger, { ...release, held: 99 }] }),
    null,
  );
  assert.equal(
    report({
      ...empty,
      ledger: [top, { ...top, seq: 2, available: 20000000 }],
    }),
    null,
  );
});

void test('incompatible timing samples do not become dashboard metrics', () => {
  for (const change of [{ stream: false }, { total: 0 }]) {
    assert.equal(
      report({ ...empty, calls: [{ ...call(1), ...change }] }),
      null,
    );
  }
});

void test('offline cohorts use the same UTC day at verified completion as persistent analytics', () => {
  const facts = [
    {
      owner: id(0),
      operation: id(10),
      name: EVENT.SIGNUP,
      time: 0,
      version: VERSION,
    },
  ];
  const run = (started: number, total: number | null) =>
    report({ ...empty, facts, calls: [{ ...call(0), started, total }] });
  const crossing = run(day - 1000, 2000);
  assert.equal(crossing?.retentionD1.converted, 1);
  assert.equal(run(7 * day - 1000, 1000)?.activation7d.converted, 0);
  assert.equal(run(day, null)?.retentionD1.converted, 0);
  assert.equal(run(empty.until - 1, 1)?.externalOwners, 0);
  assert.equal(run(day - 1, 1)?.retentionD1.converted, 1);
});
