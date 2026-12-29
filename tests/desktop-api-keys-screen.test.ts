import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { toolOfKey } from '../apps/desktop/src/ui/AgentTools';
import { suggestedName } from '../apps/desktop/src/ui/KeyMaker';

const read = async (name: string) =>
  (await readFile('apps/desktop/src/ui/' + name, 'utf8')).replace(/\s+/g, ' ');

void test('API keys creates a key first and lists masked keys with Connect and Manage actions', async () => {
  const screen = await read('ApiKeysScreen.tsx');
  const keys = await read('ApiKeyTable.tsx');
  assert.ok(screen.includes('!snapshot.keys.length'));
  assert.ok(screen.includes('<KeyMaker'));
  assert.ok(screen.includes('<ApiKeyTable'));
  assert.ok(screen.includes('OpenAI compatible'));
  assert.ok(screen.includes('Anthropic compatible'));
  assert.ok(keys.includes("['Name', 'API key', 'Used', 'Limit', 'Actions']"));
  assert.ok(keys.includes("label={'Manage ' + item.name}"));
  assert.ok(keys.includes('<GearSix'));
  assert.ok(keys.includes('<LinkSimple'));
  assert.ok(keys.includes('usdcApiKeyPreview'));
  assert.doesNotMatch(keys, /\bInfo\b|Copy API key for|UsdcApiKeyField/);
});

void test('the full key can be copied only on the creation step, which closes when it is left', async () => {
  const screen = await read('ApiKeysScreen.tsx');
  const ready = await read('KeyReady.tsx');
  const card = await read('KeyCard.tsx');
  assert.ok(screen.includes('dismissCreated(createdId)'));
  assert.ok(screen.includes('dismissCreated(key.id)'));
  assert.ok(
    (await read('useUsdcApiKeys.ts')).includes('USDC_API_ACTION.FINISH_CREATE'),
  );
  assert.ok(ready.includes('USDC_API_ACTION.COPY_KEY'));
  assert.ok(ready.includes('state.copyable.includes(id)'));
  assert.ok(ready.includes('value={usdcApiKeyPreview(apiKey)}'));
  assert.doesNotMatch(card + ready, /secret/i);
  assert.doesNotMatch(
    await read('UsdcApiKeyDetails.tsx'),
    /Copy API key|Show API key|reveal/i,
  );
});

void test('Connect agents starts with the coding tool and sends key creation to API keys', async () => {
  const connect = await read('UsdcApiKeys.tsx');
  const tools = await read('AgentTools.tsx');
  assert.ok(connect.includes('<AgentTools'));
  assert.ok(connect.includes('onCreateKey(guide.tool)'));
  assert.doesNotMatch(connect, /<ApiKeyTable|<KeyMaker/);
  assert.ok(tools.includes('Choose your coding tool'));
  assert.doesNotMatch(tools, /Not set up/);
});

void test('a key shows the logo of the tool its name starts with', () => {
  assert.equal(toolOfKey('Claude Code'), 'claude');
  assert.equal(toolOfKey('Codex 2'), 'codex');
  assert.equal(toolOfKey('My app'), 'other');
  assert.equal(toolOfKey('Pipeline'), 'other');
});

void test('a suggested key name is never already in use', () => {
  const names = (...used: string[]) => used.map((name) => ({ name }));
  assert.equal(suggestedName('codex', []), 'Codex');
  assert.equal(suggestedName('codex', names('Codex')), 'Codex 2');
  assert.equal(suggestedName('codex', names('Codex', 'Codex 3')), 'Codex 2');
  assert.equal(suggestedName('pi', names('Pipeline')), 'Pi');
});
