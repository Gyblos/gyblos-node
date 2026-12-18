import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { DEVNET } from '@gyblos/config/network';
import { AnswerModel } from '@gyblos/desktop/answer-model';
import { ComposerFunding } from '@gyblos/desktop/composer-funding-view';
import type { BuyerFunding } from '@gyblos/desktop/funding-model';
import { emptyX402 } from '@gyblos/desktop/x402-model';

import { renderMarkup } from './support/desktop-markup';

const FUNDING: BuyerFunding = {
  network: DEVNET,
  payer: 'synthetic-payer',
  balanceAtomic: '2000000',
  faucetAvailable: false,
  channelRemainingAtomic: null,
};

function composer(input: { checking: boolean; settled: boolean }) {
  return renderMarkup(
    ComposerFunding({
      buyer: {
        state: { summary: emptyX402(), policy: null },
        busy: false,
        settled: input.settled,
        run: async () => null,
        stop: async () => undefined,
        flush: () => undefined,
        refresh: async () => true,
      },
      checking: input.checking,
      funding: input.settled ? FUNDING : null,
      held: input.settled ? '0' : null,
    }),
  );
}

const count = (html: string, pattern: RegExp) =>
  html.match(new RegExp(pattern.source, 'g'))?.length ?? 0;

void test('a balance check shows a placeholder in a fixed value slot for every figure, not spinner text', () => {
  const html = composer({ checking: true, settled: true });
  assert.equal(count(html, /class="pk-tab-value"/), 3);
  assert.equal(count(html, /class="pk-value-placeholder"/), 3);
  assert.doesNotMatch(html, /ui-inline-spinner/);
  assert.doesNotMatch(html, /data-value/);
});

void test('the composer keeps the placeholder until the first balance read settles', () => {
  const html = composer({ checking: false, settled: false });
  assert.equal(count(html, /class="pk-value-placeholder"/), 3);
  assert.doesNotMatch(html, /Unknown/);
});

void test('a settled read with no balance shows Unknown in the same value slot', () => {
  const html = composer({ checking: false, settled: true });
  assert.doesNotMatch(html, /pk-value-placeholder/);
  assert.match(
    html,
    /<span class="pk-tab-value"><strong data-value="true">2\.00<\/strong><\/span>/,
  );
  const unknown = renderMarkup(
    ComposerFunding({
      buyer: {
        state: { summary: emptyX402(), policy: null, error: 'unavailable' },
        busy: false,
        settled: true,
        run: async () => null,
        stop: async () => undefined,
        flush: () => undefined,
        refresh: async () => true,
      },
      checking: false,
      funding: null,
      held: null,
    }),
  );
  assert.equal(
    count(
      unknown,
      /<span class="pk-tab-value"><strong data-value="true">Unknown<\/strong><\/span>/,
    ),
    3,
  );
});

void test('an answer shows the model that answered with its lab mark', () => {
  const html = renderMarkup(
    AnswerModel({
      model: { id: 'qwen3-0.6b', name: 'qwen3-0.6b', free: true },
    }),
  );
  assert.match(
    html,
    /^<span class="pk-answer-model"><span class="model-mark" data-model="qwen3-0\.6b" aria-hidden="true">[\s\S]*?<\/span><span class="pk-answer-model-name">qwen3-0\.6b<\/span><\/span>$/,
  );
});

void test('the answer actions row starts with the model label for answers with text and uses 16 px light icons', async () => {
  const source = await readFile('apps/desktop/src/ui/ChatAnswer.tsx', 'utf8');
  assert.match(
    source,
    /<div className="answer-actions">\s*\{message\.text && <AnswerModel model=\{message\.model\} \/>\}/,
  );
  assert.equal(source.match(/size=\{16\} weight="light" \/>/g)?.length, 4);
  assert.doesNotMatch(source, /size=\{14\}/);
});

void test('wide hover layouts reveal answer actions on hover or focus, keep the latest visible and dim disabled ones', async () => {
  const css = await readFile('apps/desktop/src/ui/desktop-design.css', 'utf8');
  const at = css.indexOf('@media (hover: hover) and (min-width: 900px)');
  assert.ok(at >= 0);
  const block = css.slice(at, css.indexOf('\n}\n', at));
  assert.match(block, /\.answer-actions\s+\.ui-icon-button \{\s*opacity: 0;/);
  assert.match(
    block,
    /\.chat-answer:is\(:hover, :focus-within\)\s+\.answer-actions\s+\.ui-icon-button,/,
  );
  assert.match(
    block,
    /\.chat-turn:has\(> \.chat-answer\):not\(:has\(~ \.chat-turn > \.chat-answer\)\)\s+\.answer-actions\s+\.ui-icon-button \{\s*opacity: 1;/,
  );
  assert.match(block, /\.ui-icon-button:disabled \{\s*opacity: 0\.4;/);
  assert.match(css, /\.pk-value-placeholder \{[^}]*animation: pk-value-pulse/);
  assert.match(
    css,
    /@media \(prefers-reduced-motion: reduce\) \{\s*html \.app\.desktop-frame \.pk-value-placeholder \{\s*animation: none;/,
  );
});

void test('the buyer view reports when its first balance read has settled', async () => {
  const source = await readFile('apps/desktop/src/ui/useX402.ts', 'utf8');
  assert.match(source, /const \[settled, setSettled\] = useState\(false\);/);
  assert.match(source, /setBusy\(false\);\s*setSettled\(true\);/);
  assert.match(
    source,
    /return \{ state, busy, settled, run, stop, flush, refresh \};/,
  );
});
