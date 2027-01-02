import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { buildPreview } from '../../lab/tools/desktop-preview/build';
import {
  PREVIEW_EXHAUSTED_STATE,
  type PreviewExhausted,
} from '../../lab/tools/desktop-preview/constants';
import { previewExhaustedAfterLimit } from '../../lab/tools/desktop-preview/funding';
import { testPages } from '../../lab/tools/desktop-preview/test-pages';

const WIDE = 1200;

let root = '';
let dist = '';
const render = testPages(WIDE);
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
  return render(url);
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

void test('a channel stopped at its continue limit unblocks only above that limit, and blocks again when lowered', () => {
  const stopped: PreviewExhausted = {
    state: PREVIEW_EXHAUSTED_STATE.LIMIT,
    seller: 'seller',
    limit: '5000000',
  };
  const lowered = previewExhaustedAfterLimit(stopped, '1000000');
  const raised = previewExhaustedAfterLimit(lowered, '10000000');
  const back = previewExhaustedAfterLimit(raised, '5000000');
  assert.deepEqual(
    [lowered, raised, back].map((item) => item?.state),
    [
      PREVIEW_EXHAUSTED_STATE.LIMIT,
      PREVIEW_EXHAUSTED_STATE.CONTINUED,
      PREVIEW_EXHAUSTED_STATE.LIMIT,
    ],
  );
  assert.equal(back?.limit, '5000000');
  const review: PreviewExhausted = {
    state: PREVIEW_EXHAUSTED_STATE.CONTINUED,
    seller: 'seller',
  };
  assert.equal(
    previewExhaustedAfterLimit(review, '1000000')?.state,
    PREVIEW_EXHAUSTED_STATE.CONTINUED,
  );
});
