import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import { NETWORKS } from '@gyblos/explorer/config';
import { readCompleteDays } from '@gyblos/explorer/stats-window';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const DAY_MS = 86_400_000;
const dayOf = (at: number) => new Date(at).toISOString().split('T')[0]!;
const NOW = Date.parse('2027-04-01T12:00:00Z');

function envelope(days: string[], extra: Record<string, unknown> = {}) {
  return {
    range: 'all',
    from: days[0] ?? '2026-01-01',
    to: days.at(-1),
    historyAvailable: true,
    days: days.map((day) => ({ day, coverage: 'final' })),
    ...extra,
  };
}

function servePaginated(allDays: string[]) {
  globalThis.fetch = (async (input: unknown) => {
    const url = new URL(input as string);
    const before = url.searchParams.get('before') ?? undefined;
    const eligible = before ? allDays.filter((day) => day < before) : allDays;
    const page = eligible.slice(-92);
    const body: Record<string, unknown> = envelope(allDays);
    body.days = page.map((day) => ({ day, coverage: 'final' }));
    if (eligible.length > page.length) body.before = page[0];
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
}

void test('an all-time complete-days read follows before cursors and reassembles in order', async () => {
  const start = Date.parse('2026-01-01T00:00:00Z');
  const end = Date.parse('2027-03-31T00:00:00Z');
  const allDays: string[] = [];
  for (let at = start; at <= end; at += DAY_MS) allDays.push(dayOf(at));
  assert.ok(allDays.length > 92);
  servePaginated(allDays);
  const body = await readCompleteDays(
    'network',
    'all',
    NOW,
    false,
    NETWORKS.devnet,
  );
  const days = (body.days as { day: string }[]).map((row) => row.day);
  assert.deepEqual(days, allDays);
});

void test('an unpaginated answer without a cursor passes through complete', async () => {
  const start = Date.parse('2026-01-01T00:00:00Z');
  const allDays: string[] = [];
  for (let at = start; at <= Date.parse('2027-03-31T00:00:00Z'); at += DAY_MS)
    allDays.push(dayOf(at));
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(envelope(allDays)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch;
  const body = await readCompleteDays(
    'network',
    'all',
    NOW,
    false,
    NETWORKS.devnet,
  );
  assert.equal((body.days as unknown[]).length, allDays.length);
});

void test('a non-decreasing cursor is rejected rather than looping forever', async () => {
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify(envelope(['2027-03-31'], { before: '2027-03-31' })),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      },
    )) as typeof fetch;
  await assert.rejects(
    readCompleteDays('network', 'all', NOW, false, NETWORKS.devnet),
  );
});

void test('a creeping cursor that never terminates is rejected after the page cap', async () => {
  let cursorMs = Date.parse('2027-03-31T00:00:00Z');
  globalThis.fetch = (async () => {
    cursorMs -= DAY_MS;
    const cursor = dayOf(cursorMs);
    return new Response(
      JSON.stringify(envelope(['2027-03-31'], { before: cursor })),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      },
    );
  }) as typeof fetch;
  await assert.rejects(
    readCompleteDays('network', 'all', NOW, false, NETWORKS.devnet),
  );
});

void test('a cursor not after the history start is rejected as impossible', async () => {
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify(
        envelope(['2026-01-01', '2027-03-31'], { before: '2025-12-31' }),
      ),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      },
    )) as typeof fetch;
  await assert.rejects(
    readCompleteDays('network', 'all', NOW, false, NETWORKS.devnet),
  );
});
