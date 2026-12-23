import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { previewStyles } from '../support/desktop-preview-styles';

const preview = new URL('../../lab/tools/desktop-preview/', import.meta.url);
const source = (path: string) => readFile(new URL(path, preview), 'utf8');

void test('the account spending limit rejects zero like the key form', async () => {
  const x402 = await source('views/X402Payments.tsx.preview');
  assert.match(
    x402,
    /if \(limitAtomic === '0'\) throw new Error\('Enter an amount above 0 USDC\.'\);/,
  );
});

void test('the billing limit row rejects zero like the key form', async () => {
  const payments = await source('views/Payments.tsx.preview');
  assert.match(payments, /atomic === 0n\s*\? 'Enter an amount above 0 USDC\.'/);
});

void test('agent verification has its own step after configuration', async () => {
  const keys = await source('views/UsdcApiKeys.tsx.preview');
  const verify = keys.indexOf('<li data-done={verified}>');
  assert.ok(verify > keys.indexOf('onClick={() => connect(guideKey.id)}'));
  assert.ok(verify < keys.indexOf('Retry check'));
  assert.match(
    keys,
    /const verified = !!connection\?\.path && check === 'verified'/,
  );
});

void test('manual setup distinguishes copied fields from a verified agent', async () => {
  const keys = await source('views/UsdcApiKeys.tsx.preview');
  assert.match(keys, /setup\?\.keyCopied && setup.urlCopied/);
  assert.match(keys, /Details copied/);
  assert.match(keys, /recordCopy\('keyCopied'\)/);
  assert.match(keys, /recordCopy\('urlCopied'\)/);
});

void test('compact agent cards fit five tools in the narrow guide', async () => {
  const css = await previewStyles();
  assert.match(
    css,
    /\.preview-tool-grid \{\s*grid-template-columns: repeat\(auto-fit, minmax\(min\(100%, 6rem\), 1fr\)\)/,
  );
});

void test('agent setup is first in welcome, navigation and quick actions', async () => {
  const kit = await source('views/PreviewKit.tsx.preview');
  const rail = await source('views/BuyerSidebar.tsx.preview');
  assert.match(kit, /const destinations = \[\s*\{ value: UI_VIEW.CONNECT/);
  assert.match(kit, /useState<Destination>\(destinations\[0\].value\)/);
  assert.match(rail, /const RAIL = \[\s*\{ view: UI_VIEW.CONNECT/);
  assert.doesNotMatch(rail, /pages.slice/);
});

void test('setup hides empty key management, inactive statuses and premature steps', async () => {
  const keys = await source('views/UsdcApiKeys.tsx.preview');
  assert.doesNotMatch(
    keys,
    /Not set up|Create your first API key|Choose a key, connect your tool/,
  );
  assert.match(keys, /oneClick && guideKey && !connection\?\.path && \(/);
  assert.match(keys, /oneClick && connection\?\.path && \(/);
  assert.match(keys, /snapshot.keys.length > 0 && \(\s*<section/);
  assert.doesNotMatch(keys, /<details|<summary/);
  assert.ok(keys.includes('aria-expanded={showFiles}'));
  assert.ok(keys.includes('Configuration files'));
  assert.ok(keys.includes('showFiles ? CaretUp : CaretDown'));
  assert.ok(keys.includes('value={connection.path}'));
  assert.ok(keys.includes('value={connection.keyFile}'));
  assert.ok(
    (await previewStyles()).includes(
      '#preview-tool-guide .preview-steps .ui-facts {',
    ),
  );
});

void test('switching pages preserves the chosen agent and setup in the app session', async () => {
  const build = await source('brand-build.ts');
  const keys = await source('views/UsdcApiKeys.tsx.preview');
  assert.match(build, /const agentGuide = useAgentGuide\(\)/);
  assert.match(build, /guide=\{agentGuide\}/);
  const hook = keys.slice(
    keys.indexOf('export function useAgentGuide'),
    keys.indexOf('export function UsdcApiKeys'),
  );
  for (const state of ['guideId', 'tool', 'setups'])
    assert.ok(hook.includes(state));
});

void test('agent preview selects a detected tool and only verifies a free model reply', async () => {
  const { detectedAgents, previewAgentReply } =
    await import('../../lab/tools/desktop-preview/agent-setup');
  assert.deepEqual(detectedAgents('codex,unknown,pi,codex'), ['codex', 'pi']);
  assert.deepEqual(detectedAgents(''), []);
  assert.ok(detectedAgents(null).includes('opencode'));
  assert.equal(previewAgentReply(null, false), null);
  assert.equal(previewAgentReply('paid', false), null);
  assert.equal(previewAgentReply('qwen3-0.6b', true), null);
  assert.equal(previewAgentReply('qwen3-0.6b', false), '4');
});

void test('creating a key selects it and waits for an explicit connection', async () => {
  const keys = await source('views/UsdcApiKeys.tsx.preview');
  assert.ok(keys.includes('agent={oneClick ? toolNames[tool] : undefined}'));
  assert.ok(keys.includes('choose(created.id)'));
  assert.ok(keys.includes('onClick={() => connect(guideKey.id)}'));
  assert.doesNotMatch(keys, /connect\(created.id\)|Create &amp; connect/);
  assert.ok(keys.includes("check: 'checking'"));
  assert.ok(keys.includes('previewAgentReply('));
  assert.ok(keys.includes("setCheck('checking')"));
});

void test('agent onboarding starts with a positive USDC limit and leaves channel routing automatic', async () => {
  const keys = await source('views/UsdcApiKeys.tsx.preview');
  assert.doesNotMatch(keys, /const \[limit, setLimit\] = useState\('0'\)/);
  assert.doesNotMatch(keys, /KeyChannelPicker|channelByKey|channelId/);
  assert.ok(keys.includes('Lifetime spending limit'));
  assert.ok(keys.includes('create(name.trim(), atomic)'));
  assert.ok(keys.includes('Create API key'));
  assert.equal(keys.split('action: USDC_API_ACTION.CREATE').length, 2);
  assert.ok(keys.includes('if (!snapshot || newDisabled) return'));
});

void test('key limits have no paid toggle and no free-only choice', async () => {
  const keys = await source('views/UsdcApiKeys.tsx.preview');
  assert.doesNotMatch(
    keys,
    /The connection test is free|test a free model|Enable paid models in Billing/,
  );
  assert.doesNotMatch(
    keys,
    /PaidAccessRow|paidEnabled|setPaidAccess|usePaidAccess/,
  );
  assert.doesNotMatch(
    keys,
    /Free only|Free models only|allows free models only/,
  );
  const kit = await source('views/PreviewKit.tsx.preview');
  assert.doesNotMatch(kit, /PaidAccessRow|usePaidAccess|Use paid models/);
});

void test('agent status shows the next action without the simulated prompt or reply', async () => {
  const keys = await source('views/UsdcApiKeys.tsx.preview');
  assert.doesNotMatch(keys, /2 \+ 2|connection.reply|\{state.model\} · Free/);
  assert.ok(keys.includes('connectedHint[tool]'));
  assert.ok(keys.includes('Test again'));
});

void test('agent guide has no paid-access row and offers reconnect after verification', async () => {
  const keys = await source('views/UsdcApiKeys.tsx.preview');
  const guide = keys.slice(keys.indexOf('<ol className="preview-steps"'));
  assert.doesNotMatch(guide, /Paid models are off|Open Billing/);
  assert.doesNotMatch(guide, /PaidAccessRow|setPaidAccess/);
  assert.match(
    guide,
    /Connection verified[\s\S]*connect\(guideKey.id\)[\s\S]*Reconnect/,
  );
  assert.ok(guide.includes("setCheck('checking')"));
});
