import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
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
import { render } from '../../lab/tools/desktop-preview/preview-render';
import { previewStyles } from '../support/desktop-preview-styles';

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
  const css = await previewStyles();
  const start = css.indexOf('.gy-picker .gy-option .ui-item-title strong');
  assert.ok(start > 0, 'the picker name rule exists');
  const block = css.slice(start, css.indexOf('}', start));
  assert.match(block, /white-space: normal/);
  assert.doesNotMatch(block, /text-overflow: ellipsis/);
  assert.doesNotMatch(block, /white-space: nowrap/);
});

void test('a model row keeps the name and price, and the details card holds the rest', async () => {
  const dropdown = await source('views/ModelDropdown.tsx.preview');
  assert.doesNotMatch(dropdown, /ModelMenuBadges|gy-context/);
  const start = dropdown.indexOf('className="gy-inspector"');
  assert.ok(start > 0, 'the details card exists');
  const card = dropdown.slice(start, dropdown.indexOf('</Facts>', start));
  for (const label of ['Context', 'In / 1M', 'Out / 1M'])
    assert.ok(card.includes('label="' + label + '"'), label);
  assert.doesNotMatch(card, /<Button|<IconButton/);
});

void test('a paid row opens Top up at an empty balance and the footer offers Add funds once', async () => {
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
  assert.doesNotMatch(dropdown, /!!onTopUp|>Top up</);
  assert.match(
    dropdown,
    /\(networkOnly \|\| broke\) && \(\s*<IconButton\s+role="menuitem"\s+label="Add funds"/,
  );
});

void test('the picker search matches the display name a network row shows', async () => {
  const dropdown = await source('views/ModelDropdown.tsx.preview');
  assert.match(
    dropdown,
    /\(item\.name \+ ' ' \+ shownName\(item\) \+ ' ' \+ lab\(item\)\)/,
  );
});

void test('journey picker models carry their catalog categories so the quick picks find them', async () => {
  const kit = await source('views/PreviewKit.tsx.preview');
  assert.match(
    kit,
    /categories: MODELS\.find\(\(entry\) => entry\.catalogId === model\.modelId\)\?\.categories/,
  );
});

void test('preview favorites are kept for the preview session, so a journey reload keeps them', async () => {
  const kit = await source('views/PreviewKit.tsx.preview');
  const dropdown = await source('views/ModelDropdown.tsx.preview');
  assert.match(kit, /sessionStorage/);
  assert.match(
    kit,
    /export const savedFavorites = new Set<string>\(readSavedFavorites\(\)\);/,
  );
  assert.match(kit, /export function toggleSavedFavorite\(/);
  assert.match(dropdown, /toggleSavedFavorite\(id\);/);
  assert.doesNotMatch(dropdown, /savedFavorites\.add\(id\)/);
});

void test('the footer balance leaves a journey page for Billing instead of keeping the journey amount', async () => {
  const kit = await source('views/PreviewKit.tsx.preview');
  assert.match(
    kit,
    /journey \? leaveJourney\(\) : window\.previewNavigate\?\.\(UI_VIEW\.PAYMENTS\)/,
  );
  assert.match(kit, /journeyLeaveQuery\(location\.search\)/);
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

void test('the continue-limit fixture records its stop point, and the settings field uses it', async () => {
  const funding = await source('funding.ts');
  assert.match(
    funding,
    /const limit =\s+state === PREVIEW_EXHAUSTED_STATE\.LIMIT\s+\? previewContinueAtomic\(query\)\s+: undefined;/,
  );
  const settings = await source('views/Settings.tsx.preview');
  assert.match(
    settings,
    /previewExhaustedAfterLimit\(window\.previewExhausted, String\(atomic\)\)/,
  );
});

void test('a question held while the channel opens is sent when the channel is ready', async () => {
  const kit = await source('views/PreviewKit.tsx.preview');
  assert.match(kit, /const ready = journeyReadyRoute\(route\);/);
  assert.match(kit, /function journeyReplace\(route: JourneyRoute\)/);
  assert.match(
    kit,
    /window\.setTimeout\(\(\) => journeyReplace\(ready\), JOURNEY_READY_DELAY_MS\)/,
  );
  assert.match(
    kit,
    /\{preparing && <JourneyUserTurn text=\{JOURNEY_QUESTION\.THIRD\} note="Waiting for payment" \/>\}/,
  );
  assert.doesNotMatch(kit, /text=\{JOURNEY_QUESTION\.FIRST\} note=/);
});

void test('a blocked session storage cannot blank the preview, and catalog removals persist too', async () => {
  const kit = await source('views/PreviewKit.tsx.preview');
  const row = await source('views/ModelRow.tsx.preview');
  assert.doesNotMatch(kit, /new Set<string>\(JSON\.parse\(sessionStorage/);
  assert.match(
    kit,
    /try \{\s*const stored: unknown = JSON\.parse\(sessionStorage\.getItem\(FAVORITES_KEY\)/,
  );
  assert.match(kit, /try \{\s*sessionStorage\.setItem\(FAVORITES_KEY/);
  assert.match(
    row,
    /import \{[^}]*\btoggleSavedFavorite\b[^}]*\} from '\.\/PreviewKit'/,
  );
  assert.match(row, /toggleSavedFavorite\(id\);/);
  assert.doesNotMatch(row, /savedFavorites\.add\(id\)/);
});

void test('a top-up click row is not announced as a submenu', async () => {
  const dropdown = await source('views/ModelDropdown.tsx.preview');
  assert.match(
    dropdown,
    /aria-haspopup=\{several && !topUpClick \? 'menu' : undefined\}/,
  );
  assert.match(dropdown, /\{several && !topUpClick && <CaretRight /);
  assert.match(
    dropdown,
    /data-model=\{several && !topUpClick \? name : undefined\}/,
  );
});
