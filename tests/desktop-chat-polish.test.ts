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

function composer(input: {
  checking: boolean;
  settled: boolean;
  funded: boolean;
  error?: string;
}) {
  return renderMarkup(
    ComposerFunding({
      buyer: {
        state: {
          summary: emptyX402(),
          policy: null,
          ...(input.error && { error: input.error }),
        },
        busy: false,
        settled: input.settled,
        run: async () => null,
        stop: async () => undefined,
        flush: () => undefined,
        refresh: async () => true,
      },
      checking: input.checking,
      funding: input.funded ? FUNDING : null,
      held: input.funded ? '0' : null,
    }),
  );
}

const count = (html: string, pattern: RegExp) =>
  html.match(new RegExp(pattern.source, 'g'))?.length ?? 0;
const UNKNOWN_SLOT =
  /<span class="pk-tab-value"><strong data-value="true">Unknown<\/strong><\/span>/;

void test('a balance check shows a placeholder in a fixed value slot for every figure, not spinner text', () => {
  const html = composer({ checking: true, settled: true, funded: true });
  assert.equal(count(html, /class="pk-tab-value"/), 3);
  assert.equal(count(html, /class="pk-value-placeholder"/), 3);
  assert.equal(count(html, /aria-busy="true"/), 3);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /Checking balance…/);
  assert.doesNotMatch(html, /ui-inline-spinner/);
  assert.doesNotMatch(html, /data-value/);
});

void test('the composer keeps the placeholder until the first balance read settles', () => {
  const html = composer({ checking: false, settled: false, funded: false });
  assert.equal(count(html, /class="pk-value-placeholder"/), 3);
  assert.doesNotMatch(html, /Unknown/);
});

void test('a settled read shows its value in the same value slot', () => {
  const html = composer({ checking: false, settled: true, funded: true });
  assert.doesNotMatch(html, /pk-value-placeholder/);
  assert.equal(count(html, /aria-busy="false"/), 3);
  assert.match(html, /Balance, last checked,/);
  assert.match(
    html,
    /<span class="pk-tab-value"><strong data-value="true">2\.00<\/strong><\/span>/,
  );
});

void test('a settled read that observed no balance shows Unknown, never a placeholder', () => {
  for (const error of [undefined, 'unavailable']) {
    const html = composer({
      checking: false,
      settled: true,
      funded: false,
      ...(error && { error }),
    });
    assert.doesNotMatch(html, /pk-value-placeholder/);
    assert.equal(count(html, UNKNOWN_SLOT), 3, String(error));
  }
});

void test('an answer shows the model that answered with its lab mark', () => {
  const html = renderMarkup(
    AnswerModel({
      model: { id: 'qwen3-0.6b', name: 'qwen3-0.6b', free: true },
    }),
  );
  assert.match(
    html,
    /^<span class="pk-answer-model"><span class="model-mark" data-family="qwen" data-model="qwen3-0\.6b" aria-hidden="true">[\s\S]*?<\/span><span class="pk-answer-model-name" title="qwen3-0\.6b">Qwen3 0\.6B<\/span><\/span>$/,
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
  assert.match(source, /turns\.leave\(\);\s*setSettled\(true\);/);
  assert.match(
    source,
    /return \{ state, busy, settled, run, stop, flush, refresh \};/,
  );
});
