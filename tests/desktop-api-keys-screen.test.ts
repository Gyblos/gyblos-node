import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

void test('API keys lists the masked keys before Connect a tool, with Connect and Manage actions and copy only at creation', async () => {
  const keys = (
    await readFile('apps/desktop/src/ui/UsdcApiKeys.tsx', 'utf8')
  ).replace(/\s+/g, ' ');
  const details = await readFile(
    'apps/desktop/src/ui/UsdcApiKeyDetails.tsx',
    'utf8',
  );
  const table = keys.indexOf('<h2>API keys</h2>');
  const tool = keys.indexOf(
    '<h2 id="preview-tools-heading">Connect a tool</h2>',
  );
  assert.ok(table > 0 && tool > table);
  assert.match(
    keys,
    /headings=\{\[ ?'Name', 'API key', 'State', 'Used \/ limit', 'Actions',? ?\]\}/,
  );
  assert.ok(keys.includes("label={'Manage ' + item.name}"));
  assert.ok(keys.includes('<GearSix'));
  assert.ok(keys.includes('<LinkSimple'));
  assert.ok(keys.includes('usdcApiKeyPreview'));
  assert.ok(keys.includes('dismissCreated(createdId)'));
  assert.ok(
    (await readFile('apps/desktop/src/ui/useUsdcApiKeys.ts', 'utf8')).includes(
      'USDC_API_ACTION.FINISH_CREATE',
    ),
  );
  assert.ok(
    keys.includes(
      'One key per tool or computer. Each key has its own limit; usage and spending for every key are in Usage and Billing.',
    ),
  );
  assert.doesNotMatch(keys, /\bInfo\b|Copy API key for|UsdcApiKeyField/);
  assert.doesNotMatch(details, /Copy API key|Show API key|reveal/i);
});
