import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { buildPreview } from '../../lab/tools/desktop-preview/build';
import { render } from '../../lab/tools/desktop-preview/preview-render';

const preview = new URL('../../lab/tools/desktop-preview/', import.meta.url);
const source = (path: string) => readFile(new URL(path, preview), 'utf8');

const WIDE = 1200;

let root = '';
let dist = '';
let serial = 0;
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'gyblos-model-menu-'));
  dist = await buildPreview(join(root, 'dist'));
});
after(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});
async function chatHtml() {
  const url = pathToFileURL(join(dist, 'index.html'));
  url.search = '?screen=chat';
  return render(join(root, 'browser-' + serial++), url, WIDE);
}
function networkRow(html: string, id: string) {
  const start = html.indexOf('data-model-row="' + id + '"');
  assert.ok(start > 0, id + ' is listed in the composer model menu');
  return html.slice(start, html.indexOf('</button>', start));
}

void test('network rows show the family name and size, never the raw model id', async () => {
  const html = await chatHtml();
  assert.match(
    networkRow(html, 'qwen3-0.6b'),
    /<strong[^>]*>Qwen3 0\.6B<\/strong>/,
  );
  assert.match(
    networkRow(html, 'llama-3.2-3b'),
    /<strong[^>]*>Llama 3\.2 3B<\/strong>/,
  );
  assert.match(
    networkRow(html, 'gemma-3-4b'),
    /<strong[^>]*>Gemma 3 4B<\/strong>/,
  );
  const rows = html.match(/data-model-row="[^"]+"[\s\S]*?<\/button>/g) ?? [];
  assert.ok(rows.length > 10, 'the composer menu lists its rows');
  for (const row of rows)
    assert.doesNotMatch(row, /<strong[^>]*>[a-z0-9.-]+<\/strong>/);
});

void test('a multi-seller row keeps one compact price token and no seller or access badges', async () => {
  const html = await chatHtml();
  const llama = networkRow(html, 'llama-3.2-3b');
  assert.match(llama, />from \$0\.06 \/ \$0\.18</);
  assert.doesNotMatch(llama, /sellers?</);
  assert.doesNotMatch(llama, /Free and paid/);
  assert.doesNotMatch(llama, /M input/);
  assert.match(networkRow(html, 'qwen3-0.6b'), />Free</);
  assert.doesNotMatch(networkRow(html, 'qwen3-0.6b'), /sellers?</);
});

void test('the model name in the menu wraps instead of truncating with an ellipsis', async () => {
  const css = await source('preview.css');
  const start = css.indexOf('.gy-picker .gy-option .ui-item-title strong');
  assert.ok(start > 0, 'the picker name rule exists');
  const block = css.slice(start, css.indexOf('}', start));
  assert.match(block, /white-space: normal/);
  assert.doesNotMatch(block, /text-overflow: ellipsis/);
  assert.doesNotMatch(block, /white-space: nowrap/);
});

void test('the shared dropdown moves the seller count and access into the inspector', async () => {
  const dropdown = await source('views/ModelDropdown.tsx.preview');
  assert.doesNotMatch(dropdown, /ModelMenuBadges/);
  assert.match(dropdown, /sellerCount\(focused\[1\]\)/);
  assert.match(dropdown, /accessLabel\(focused\[1\]\)/);
  assert.match(dropdown, /<strong>\{shownName\(detail\)\}<\/strong>/);
});

void test('a paid row offers Top up at an empty balance; the free fallback only changes the click', async () => {
  const dropdown = await source('views/ModelDropdown.tsx.preview');
  assert.match(
    dropdown,
    /const topUpRow = broke && !list\.some\(\(item\) => item\.free\);/,
  );
  assert.match(dropdown, /const topUpClick = topUpRow && !fallback;/);
  assert.match(
    dropdown,
    /if \(topUpClick\) \{\s*close\(\);\s*if \(onTopUp\) onTopUp\(first\.id\);\s*else openPreviewFunds\(\);/,
  );
  assert.doesNotMatch(dropdown, /!!onTopUp/);
});

void test('a top-up click row is not announced as a submenu', async () => {
  const dropdown = await source('views/ModelDropdown.tsx.preview');
  assert.match(
    dropdown,
    /aria-haspopup=\{several && !topUpClick \? 'menu' : undefined\}/,
  );
  assert.match(dropdown, /\{several && !topUpClick \? \(/);
});
