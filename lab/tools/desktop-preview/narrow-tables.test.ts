import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { DESKTOP } from '@gyblos/desktop/window-chrome';

import { buildPreview } from './build';
import { probePreview } from './probe-preview';

const WIDE = 1200;
const HALF_SCREEN = 691;
const MENU_WIDTHS = [
  DESKTOP.MIN_WIDTH,
  HALF_SCREEN,
  725,
  900,
  DESKTOP.WIDTH,
  WIDE,
];
const CHANNELS = ['Seller', 'Model', 'Used / deposit', 'State', 'Action'];
const USAGE = [
  'Chat or API key',
  'Source',
  'Requests',
  'Tokens',
  'Last activity',
  'Details',
];
const TABLES: [string, string[], Record<string, string>][] = [
  [
    'Payment channels table',
    CHANNELS,
    { screen: 'payments', tab: 'channels', pool: 'several' },
  ],
  [
    'Payment channels table',
    CHANNELS,
    { screen: 'payments', tab: 'channels', pool: 'closing' },
  ],
  [
    'Payment history table',
    ['Date', 'Source', 'Amount', 'Payment ID', 'Details'],
    { screen: 'payments', tab: 'history' },
  ],
  ['Usage history table', USAGE, { screen: 'activity' }],
  [
    'Usage history table',
    ['Model', 'Requests', 'Tokens', 'Cost'],
    { screen: 'activity', view: 'models' },
  ],
  [
    'API key list',
    ['Name', 'API key', 'State', 'Used / limit', 'Actions'],
    { screen: 'connections' },
  ],
];

let root = '';
let dist = '';
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'gyblos-narrow-tables-'));
  dist = await buildPreview(join(root, 'dist'));
});
after(async () => {
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

for (const [label, headings, params] of TABLES)
  void test(`${label} keeps aligned columns at the minimum width: ${Object.values(params).join(' ')}`, async () => {
    const result = await probePreview({
      root,
      dist,
      source: await readFile(
        new URL('./check-narrow-tables.ts', import.meta.url),
        'utf8',
      ),
      invoke: `checkNarrowTable(${JSON.stringify(label)}, ${JSON.stringify(headings)})`,
      params,
      width: DESKTOP.MIN_WIDTH,
    });
    assert.equal(result.error, undefined, result.error);
    assert.equal(result.passed, 'yes');
  });

for (const sellers of [false, true])
  for (const width of MENU_WIDTHS)
    void test(`the model menu keeps one-line names at ${width}px, sellers open: ${sellers}`, async () => {
      const result = await probePreview({
        root,
        dist,
        source: await readFile(
          new URL('./check-model-menu.ts', import.meta.url),
          'utf8',
        ),
        invoke: 'checkModelMenu(' + sellers + ')',
        params: { screen: 'chat' },
        width,
      });
      assert.equal(result.error, undefined, result.error);
      assert.equal(result.passed, 'yes');
    });

void test('the model menu moves between models instead of jumping', async () => {
  const result = await probePreview({
    root,
    dist,
    source: await readFile(
      new URL('./check-model-menu.ts', import.meta.url),
      'utf8',
    ),
    invoke: 'checkModelMotion()',
    params: { screen: 'chat' },
    width: WIDE,
    reduceMotion: false,
  });
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.passed, 'yes');
});

for (const [invoke, answer] of [
  ['checkNoThinking()', ''],
  ['checkThinking()', 'thinking-done'],
] as const)
  for (const width of [DESKTOP.MIN_WIDTH, WIDE])
    void test(`the thinking button works at ${width}px, example: ${answer || 'default'}`, async () => {
      const result = await probePreview({
        root,
        dist,
        source: await readFile(
          new URL('./check-thinking.ts', import.meta.url),
          'utf8',
        ),
        invoke,
        params: { screen: 'chat', answer },
        width,
      });
      assert.equal(result.error, undefined, result.error);
      assert.equal(result.passed, 'yes');
    });
