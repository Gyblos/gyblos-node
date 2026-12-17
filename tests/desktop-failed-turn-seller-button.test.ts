import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

void test('a seller refusal offers Review sellers before the Edit question branch, and the other never-sent reasons keep onEdit', async () => {
  const failedTurn = await readFile(
    'apps/desktop/src/ui/FailedTurn.tsx',
    'utf8',
  );
  assert.match(
    failedTurn,
    /\) : isSellerRefusal\(reason\) \? \(\s*<Button variant=\{BUTTON_VARIANT\.SECONDARY\} onClick=\{onSellers\}>\s*Review sellers\s*<\/Button>\s*\) : declined \|\| stopped \|\| \(free && !shared\) \? \(\s*<Button variant=\{BUTTON_VARIANT\.SECONDARY\} onClick=\{onEdit\}>/,
  );
});
