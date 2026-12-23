import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

void test('the seller-refusal branch renders Review sellers wired to onSellers, directly ahead of the branch that renders Edit question wired to onEdit', async () => {
  const failedTurn = await readFile(
    'apps/desktop/src/ui/FailedTurn.tsx',
    'utf8',
  );
  assert.match(
    failedTurn,
    /\) : isSellerRefusal\(reason\) \? \(\s*<Button variant=\{BUTTON_VARIANT\.SECONDARY\} onClick=\{onSellers\}>\s*Review sellers\s*<\/Button>\s*\) : declined \|\| stopped \|\| \(\(free \|\| charged\) && !shared\) \? \(\s*<Button variant=\{BUTTON_VARIANT\.SECONDARY\} onClick=\{onEdit\}>/,
  );
});
