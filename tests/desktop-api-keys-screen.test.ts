import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

void test('Connect agents puts the coding tool first and the masked keys below, with Connect and Manage actions and copy only at creation', async () => {
  const read = async (name: string) =>
    (await readFile('apps/desktop/src/ui/' + name, 'utf8')).replace(
      /\s+/g,
      ' ',
    );
  const screen = await read('UsdcApiKeys.tsx');
  const keys = await read('ApiKeyTable.tsx');
  const tools = await read('AgentTools.tsx');
  const details = await readFile(
    'apps/desktop/src/ui/UsdcApiKeyDetails.tsx',
    'utf8',
  );
  const tool = screen.indexOf('<AgentTools');
  assert.ok(tool > 0 && screen.indexOf('<ApiKeyTable') > tool);
  assert.ok(tools.includes('Choose your coding tool'));
  assert.doesNotMatch(tools, /Not set up/);
  assert.ok(keys.includes('<h2>API keys</h2>'));
  assert.ok(
    keys.includes("['Name', 'API key', 'State', 'Used / limit', 'Actions']"),
  );
  assert.ok(keys.includes("label={'Manage ' + item.name}"));
  assert.ok(keys.includes('<GearSix'));
  assert.ok(keys.includes('<LinkSimple'));
  assert.ok(keys.includes('usdcApiKeyPreview'));
  assert.ok(screen.includes('dismissCreated(createdId)'));
  assert.ok(
    (await readFile('apps/desktop/src/ui/useUsdcApiKeys.ts', 'utf8')).includes(
      'USDC_API_ACTION.FINISH_CREATE',
    ),
  );
  assert.doesNotMatch(keys, /\bInfo\b|Copy API key for|UsdcApiKeyField/);
  assert.doesNotMatch(details, /Copy API key|Show API key|reveal/i);
});
