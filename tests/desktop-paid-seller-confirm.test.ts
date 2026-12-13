import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import * as x402 from '@gyblos/desktop/x402-model';
import { MODEL_IDS } from '@gyblos/protocol/constants';

void test('a model whose token counts cannot be verified has a refusal, and a verifiable model has none', () => {
  assert.match(
    x402.unverifiableModelNotice(MODEL_IDS.DEEPSEEK_V4_1_FLASH) ?? '',
    /token counts cannot be verified/,
  );
  assert.equal(x402.unverifiableModelNotice(MODEL_IDS.QWEN3_0_6B), undefined);
});

void test('the paid seller dialog shows the refusal on open and keeps Confirm disabled while it applies', async () => {
  const source = await readFile(
    'apps/desktop/src/ui/PaidSellerDialog.tsx',
    'utf8',
  );
  assert.match(
    source,
    /const refusal = unverifiableModelNotice\(model\.name\);/,
  );
  assert.match(
    source,
    /disabled=\{!maximum \|\| saving \|\| buyer\.busy \|\| !!refusal\}/,
  );
  assert.match(
    source,
    /if \(!buyer\.busy && !saving && !refusal\) void select\(\);/,
  );
});
