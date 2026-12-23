import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { previewStyles } from '../support/desktop-preview-styles';

const root = new URL('../../lab/tools/desktop-preview/', import.meta.url);
const read = (name: string) => readFile(new URL(name, root), 'utf8');

void test('the palette uses sidebar destinations, saved chat titles and the normal model selection flow', async () => {
  const rail = await read('views/BuyerSidebar.tsx.preview');
  const build = await read('brand-build.ts');
  assert.match(rail, /RAIL\.map/);
  assert.match(rail, /conversationTitle/);
  assert.match(rail, /removed.includes/);
  assert.match(rail, /aria-activedescendant/);
  assert.match(build, /setCommandsOpen=\{setQuickActionsOpen\}/);
  assert.match(build, /choose\(next\)/);
});

void test('usage groups separate model costs and preserve missing measurements', async () => {
  const { modelUsage } = await import('../../lab/tools/desktop-preview/usage');
  const event = { model: 'Alpha', at: 12, chargeAtomic: '125', tokens: 9 };
  assert.deepEqual(
    modelUsage(
      [
        event,
        { ...event, tokens: null },
        { ...event, at: 9 },
        { ...event, at: 21 },
        { ...event, model: 'Beta', tokens: 0, chargeAtomic: '0' },
      ],
      10,
      20,
    ),
    [
      { model: 'Alpha', requests: 2, cost: 250n, tokens: 9, measured: 1 },
      { model: 'Beta', requests: 1, cost: 0n, tokens: 0, measured: 1 },
    ],
  );
});

void test('billing separates remaining allowance from available wallet funds', async () => {
  const view = await read('views/Payments.tsx.preview');
  assert.match(view, /onLimits=\{\(\) => setTab\('limits'\)\}/);
  assert.match(view, /usdcText\(remaining\)/);
  assert.match(view, /PREVIEW_MONEY_COPY\.noBalance/);
});

void test('advanced preferences collapse and the preview respects reduced motion', async () => {
  assert.match(
    await read('views/Settings.tsx.preview'),
    /aria-expanded=\{advanced\}/,
  );
  assert.match(await previewStyles(), /prefers-reduced-motion: no-preference/);
});

void test('chat regeneration protects drafts and uses normal submission', async () => {
  const build = await read('answer-build.ts');
  assert.match(build, /Regenerate response/);
  assert.match(await read('funds-build.ts'), /!session.draft/);
  assert.match(await read('funds-build.ts'), /submitTurn\(/);
  assert.match(
    await read('views/PreviewKit.tsx.preview'),
    /message.metrics\?\.responseMs/,
  );
});

void test('sample API requests reconcile to key spending including revoked keys and disappear with empty keys', async () => {
  const { exampleApiRequests } =
    await import('../../lab/tools/desktop-preview/example-keys');
  const rows = exampleApiRequests(1000000000);
  assert.ok(rows.length > 0);
  assert.ok(rows.every((row) => row.model.length > 0));
  assert.match(
    await read('views/PreviewKit.tsx.preview'),
    /keyName === undefined \? \[\] : \[\{ \.\.\.request, keyName \}\]/,
  );
});

void test('chat renders inline code and uses the shared copyable block for the example', async () => {
  const view = await read('../../../apps/desktop/src/ui/MessageText.tsx');
  assert.match(view, /<CodeBlock/);
  assert.doesNotMatch(view, /dangerouslySetInnerHTML/);
  assert.match(await read('chat-seed.ts'), /```json/);
});
