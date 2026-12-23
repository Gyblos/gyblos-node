import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

import { previewStyles } from '../support/desktop-preview-styles';

const views = 'lab/tools/desktop-preview/views/';
const icons = async () =>
  (await readFile('apps/desktop/src/ui/Icons.tsx', 'utf8')) +
  (await readFile(views + 'MockupIcons.tsx.preview', 'utf8'));

void test('every icon a screen names has a Hugeicons drawing', async () => {
  const source = await icons();
  const files = [
    ...(await readdir('apps/desktop/src', { recursive: true }))
      .filter((name) => /\.tsx?$/.test(name))
      .map((name) => 'apps/desktop/src/' + name),
    ...(await readdir(views)).map((name) => views + name),
  ];
  const names = new Set<string>();
  for (const file of files)
    for (const [, list = ''] of (await readFile(file, 'utf8')).matchAll(
      /import\s*\{([^}]*)\}\s*from\s*'\.[^']*\/Icons'/g,
    ))
      for (const item of list.split(',')) {
        const name = item.trim().split(' as ')[0];
        if (name && !name.startsWith('type ')) names.add(name);
      }
  assert.ok(names.size > 80);
  for (const name of names)
    assert.match(source, new RegExp(`export const ${name} = icon\\(`), name);
});

void test('Usage shows one table at a time, by activity or by model', async () => {
  const usage = await readFile(views + 'ActivitySessions.tsx.preview', 'utf8');
  assert.doesNotMatch(usage, /gy-breakdown/);
  assert.match(usage, /label="Group usage by"/);
});

void test('Channels keeps its explanation behind the help mark', async () => {
  const channels = await readFile(
    views + 'BillingChannels.tsx.preview',
    'utf8',
  );
  assert.match(
    channels,
    /<InfoTip label="channels" tip=\{PREVIEW_COPY\.channelsHelp\}/,
  );
  assert.doesNotMatch(
    channels,
    /<p className="ui-help-text">\{PREVIEW_COPY\.channelsHelp\}/,
  );
});

void test('a disclosure that draws its own arrow gets no second one', async () => {
  const css = await previewStyles();
  const selectors =
    css.match(/[^{}]*\bdetails[^{}]*> summary::after \{/g) ?? [];
  assert.ok(selectors.length > 0);
  for (const selector of selectors)
    assert.match(selector, /\.preview-disclosure/);
});
