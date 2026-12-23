import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

void test('preview modal rewrite accepts Windows CRLF source files', async () => {
  const { modal } = await import('../../lab/tools/desktop-preview/modal-build');
  const source = await readFile(
    new URL('../../apps/desktop/src/ui/Modal.tsx', import.meta.url),
    'utf8',
  );
  const rewritten = modal(
    source.replaceAll('\r\n', '\n').replaceAll('\n', '\r\n'),
    'C:/repo/apps/desktop/src/ui/Modal.tsx',
    'C:/repo/apps/desktop',
  );
  assert.match(rewritten, /aside\?: ReactNode;/);
  assert.match(rewritten, /\{title\}\s*\{aside\}/);
});
