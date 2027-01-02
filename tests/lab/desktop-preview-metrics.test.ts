import assert from 'node:assert/strict';
import { test } from 'node:test';

void test('usage ranges roll back from now and keep unknown tokens distinct from zero', async () => {
  const { usageReport } = await import('../../lab/tools/desktop-preview/usage');
  const { HISTORY_RANGE } = await import('@gyblos/desktop/history-constants');
  const day = 86_400_000;
  const now = new Date(2026, 10, 18, 12).getTime();
  const chat = {
    id: 'a',
    title: 'First chat',
    source: 'Chat' as const,
    at: now,
    tokens: 12,
  };
  const api = { ...chat, id: 'b', source: 'API' as const, tokens: null };
  const events = [
    chat,
    api,
    { ...chat, at: now - 23 * 3_600_000, tokens: 8 },
    { ...chat, at: now - 25 * 3_600_000, tokens: 50 },
    { ...chat, at: now - 29 * day, tokens: 40 },
    { ...chat, at: now - 31 * day, tokens: 100 },
  ];
  const report = (range: (typeof HISTORY_RANGE)[keyof typeof HISTORY_RANGE]) =>
    usageReport(events, range, now);
  assert.deepEqual(report(HISTORY_RANGE.DAY).totals, {
    Chat: 2,
    API: 1,
    tokens: 20,
    measured: 2,
  });
  assert.equal(
    report(HISTORY_RANGE.DAY).rows.find((row) => row.id === chat.id)?.count,
    2,
  );
  assert.equal(report(HISTORY_RANGE.MONTH).totals.tokens, 110);
  assert.equal(report(HISTORY_RANGE.ALL).totals.tokens, 210);
  assert.equal(
    usageReport([{ ...api, tokens: 0 }], HISTORY_RANGE.DAY, now).totals
      .measured,
    1,
  );
});

void test('usage windows include their first millisecond and exclude the one before', async () => {
  const { previousUsageTotals, usageReport } =
    await import('../../lab/tools/desktop-preview/usage');
  const { HISTORY_RANGE } = await import('@gyblos/desktop/history-constants');
  const day = 86_400_000;
  const now = new Date(2026, 10, 18, 12).getTime();
  const event = (at: number) => ({
    id: 'example',
    source: 'Chat' as const,
    title: 'Chat',
    at,
    tokens: 1,
  });
  const events = [
    now,
    now - 7 * day,
    now - 7 * day - 1,
    now - 14 * day,
    now - 14 * day - 1,
    now + 1,
  ].map(event);
  assert.equal(usageReport(events, HISTORY_RANGE.WEEK, now).totals.Chat, 2);
  assert.equal(previousUsageTotals(events, HISTORY_RANGE.WEEK, now)?.Chat, 2);
});

void test('usage cards compare the previous window of the same length', async () => {
  const { previousUsageTotals, usageChange } =
    await import('../../lab/tools/desktop-preview/usage');
  const { HISTORY_RANGE } = await import('@gyblos/desktop/history-constants');
  const day = 86_400_000;
  const now = new Date(2026, 10, 18, 12).getTime();
  const events = [1, 8, 10, 13, 15].map((days) => ({
    id: 'example',
    source: 'Chat' as const,
    title: 'Chat',
    at: now - days * day,
    tokens: 12,
  }));
  assert.deepEqual(previousUsageTotals(events, HISTORY_RANGE.WEEK, now), {
    Chat: 3,
    API: 0,
    tokens: 36,
    measured: 3,
  });
  assert.equal(previousUsageTotals(events, HISTORY_RANGE.ALL, now), null);
  assert.equal(usageChange(36, 24), 50);
  assert.equal(usageChange(50, 0), null);
});

void test('metric changes distinguish unchanged readings from missing comparisons', async () => {
  const { usageChange } = await import('../../lab/tools/desktop-preview/usage');
  assert.equal(usageChange(0, 0), 0);
  assert.equal(usageChange(100, 100), 0);
  assert.equal(usageChange(0, 100), -100);
  assert.equal(usageChange(1, 0), null);
  assert.equal(usageChange(null, 100), null);
  assert.equal(usageChange(0, null), null);
});

void test('unobserved sources have neither a measured amount nor a measured change', async () => {
  const { measuredMetric } =
    await import('../../lab/tools/desktop-preview/usage');
  assert.deepEqual(measuredMetric(false, 0, 0), { value: null, change: null });
  assert.deepEqual(measuredMetric(true, 0, 0), { value: 0, change: 0 });
});
