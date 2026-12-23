import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { StatCard } from '@gyblos/desktop/stat-card';
import { modelUsage } from '@gyblos/desktop/usage-period';

import { renderMarkup } from './support/desktop-markup';

const root = 'apps/desktop/src/ui/';

void test('Usage by model adds requests, measured tokens and exact cost, most used first', () => {
  const request = (model: string, at: number, tokens: number | null) => ({
    model,
    at,
    tokens,
    chargeAtomic: '9007199254740993',
  });
  assert.deepEqual(
    modelUsage(
      [
        request('gemma', 5, 10),
        request('qwen', 6, 20),
        request('qwen', 7, null),
        request('qwen', 1, 99),
      ],
      5,
      7,
    ),
    [
      {
        model: 'qwen',
        requests: 2,
        cost: 18014398509481986n,
        tokens: 20,
        measured: 1,
      },
      {
        model: 'gemma',
        requests: 1,
        cost: 9007199254740993n,
        tokens: 10,
        measured: 1,
      },
    ],
  );
});

void test('a figure shows its change only when there is one to compare', () => {
  const unknown = renderMarkup(StatCard({ label: 'Tokens', value: 920 }));
  assert.match(unknown, /920/);
  assert.doesNotMatch(unknown, /preview-metric-change|preview-metric-icon/);
  assert.match(
    renderMarkup(StatCard({ label: 'Tokens', value: 920, change: 12 })),
    /preview-metric-change[^>]*data-direction="up"/,
  );
});

void test('section titles carry no icon', async () => {
  const names = (await readdir(root)).filter((name) => name.endsWith('.tsx'));
  const found = await Promise.all(
    names.map(async (name) =>
      /<Section\s[^>]*\sicon=/.test(await readFile(root + name, 'utf8'))
        ? [name]
        : [],
    ),
  );
  assert.deepEqual(found.flat(), []);
});
