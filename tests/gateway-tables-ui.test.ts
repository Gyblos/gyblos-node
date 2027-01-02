import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { creditLines, markFamily, tablePage } from '@gyblos/gateway/view';
import { MODEL_FAMILIES } from '@gyblos/protocol/model-family';

const WEB = new URL('../apps/gateway/src/web/', import.meta.url);
const MARKS = new URL('../apps/gateway/public/models/', import.meta.url);
const EXPLORER = new URL('../apps/explorer/public/models/', import.meta.url);

async function sources() {
  const files = (await readdir(WEB)).filter((file) => /\.tsx?$/.test(file));
  return Promise.all(
    files.map(async (file) => ({
      file,
      text: await readFile(new URL(file, WEB), 'utf8'),
    })),
  );
}

void test('a table page searches, sorts and stays in range when its rows shrink', () => {
  const rows = [
    { name: 'glm', tokens: 20 },
    { name: 'qwen', tokens: null },
    { name: 'GPT', tokens: 100 },
    { name: 'llama', tokens: 3 },
  ];
  const view = {
    text: (row: (typeof rows)[number]) => row.name,
    term: '',
    size: 2,
    page: 0,
  };
  const names = (page: { rows: typeof rows }) =>
    page.rows.map((row) => row.name);
  const first = tablePage(rows, view);
  assert.deepEqual(names(first), ['glm', 'qwen']);
  assert.deepEqual(
    [first.page, first.pages, first.total, first.from, first.to],
    [0, 2, 4, 1, 2],
  );
  const tokens = (row: (typeof rows)[number]) => row.tokens;
  const all = { ...view, size: 10 };
  assert.deepEqual(names(tablePage(rows, { ...all, value: tokens })), [
    'llama',
    'glm',
    'GPT',
    'qwen',
  ]);
  assert.deepEqual(
    names(tablePage(rows, { ...all, value: tokens, descending: true })),
    ['GPT', 'glm', 'llama', 'qwen'],
    'unknown values stay last in both directions',
  );
  assert.deepEqual(
    names(tablePage(rows, { ...all, value: (row) => row.name })),
    ['glm', 'GPT', 'llama', 'qwen'],
  );
  assert.deepEqual(names(tablePage(rows, { ...view, term: ' G ' })), [
    'glm',
    'GPT',
  ]);
  const clamped = tablePage(rows.slice(0, 1), { ...view, page: 3 });
  assert.deepEqual(names(clamped), ['glm']);
  assert.equal(clamped.page, 0);
  const none = tablePage(rows, { ...view, term: 'missing' });
  assert.deepEqual(
    [none.page, none.pages, none.total, none.from, none.to],
    [0, 1, 0, 0, 0],
  );
  assert.equal(rows[0]?.name, 'glm', 'sorting must not reorder the input');
});

void test('models take their lab mark with or without a gateway provider prefix', () => {
  assert.equal(markFamily('qwen3.8-flash'), 'qwen');
  assert.equal(markFamily('managed/glm-5.2'), 'zhipu');
  assert.equal(markFamily('openai/gpt-4o-mini'), 'openai');
  assert.equal(markFamily('openrouter/anthropic/claude-sonnet-4-5'), 'claude');
  assert.equal(markFamily('openrouter/meta-llama/llama-3.2-3b'), 'meta');
  assert.equal(markFamily('promo-demo'), null);
});

void test('the gateway ships exactly the Explorer marks with their license', async () => {
  const files = ['LICENSE', ...MODEL_FAMILIES.map((name) => name + '.svg')];
  assert.deepEqual((await readdir(MARKS)).sort(), files.sort());
  for (const file of files)
    assert.deepEqual(
      await readFile(new URL(file, MARKS)),
      await readFile(new URL(file, EXPLORER)),
      file,
    );
});

void test('every console table uses the shared header, search and pager', async () => {
  const direct = (await sources())
    .filter(({ text }) => text.includes("'./components/ui/table'"))
    .map(({ file }) => file);
  assert.deepEqual(direct, ['DataTable.tsx']);
});

void test('console text never separates values with middle dots', async () => {
  const dotted = (await sources())
    .filter(({ text }) => text.includes('·'))
    .map(({ file }) => file);
  assert.deepEqual(dotted, []);
});

void test('the sidebar lists welcome and purchased credit separately and never invents a balance', () => {
  const granted = { state: 'granted', remaining: 3_184_200 } as const;
  assert.deepEqual(creditLines({ welcome: granted, enabled: false }), [
    { label: 'Welcome credit', href: '#providers', micros: 3_184_200 },
  ]);
  assert.deepEqual(
    creditLines({ welcome: granted, enabled: true, available: 18_420_000 }),
    [
      { label: 'Welcome credit', href: '#providers', micros: 3_184_200 },
      { label: 'Account credits', href: '#credits', micros: 18_420_000 },
    ],
  );
  assert.deepEqual(
    creditLines({ enabled: true }),
    [{ label: 'Account credits', href: '#credits', micros: undefined }],
    'an unread balance is unknown, not zero',
  );
  for (const state of ['expired', 'eligible', 'disabled'] as const)
    assert.deepEqual(creditLines({ welcome: { state }, enabled: false }), []);
});

void test('every console action uses the shared button sizes', async () => {
  const button = await readFile(
    new URL('components/ui/button.tsx', WEB),
    'utf8',
  );
  const sizes = button.slice(
    button.indexOf('size: {'),
    button.indexOf('defaultVariants'),
  );
  assert.deepEqual(
    [...sizes.matchAll(/^ {8}'?([\w-]+)'?:/gm)].map(([, name]) => name),
    ['default', 'xs', 'sm', 'lg', 'icon', 'icon-xs', 'icon-sm', 'icon-lg'],
  );
  const signIn = (await sources()).find(({ file }) => file === 'SignIn.tsx');
  assert.ok(signIn);
  assert.doesNotMatch(signIn.text, /size: |size="(?!sm")/);
});
