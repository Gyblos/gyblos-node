import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

void test('journey price indicators use the diagonal Phosphor arrows', async () => {
  const source = await readFile(
    new URL(
      '../../lab/tools/desktop-preview/views/PreviewKit.tsx.preview',
      import.meta.url,
    ),
    'utf8',
  );
  const phosphorImport =
    source
      .split('\n')
      .find(
        (line) =>
          line.startsWith('import {') &&
          line.includes("from '@phosphor-icons/react'"),
      ) ?? '';
  assert.match(phosphorImport, /\bArrowUpRight\b/);
  assert.match(phosphorImport, /\bArrowDownRight\b/);
  assert.match(
    source,
    /\{change > 0 \? <ArrowUpRight \{\.\.\.previewIcon\(12\)\} aria-hidden="true" \/> : <ArrowDownRight \{\.\.\.previewIcon\(12\)\} aria-hidden="true" \/>\}/,
  );
  assert.match(
    source,
    /<Tag tone=\{TONE\.SUCCESS\}>\s*<ArrowDownRight \{\.\.\.previewIcon\(12\)\} aria-hidden="true" \/>\s*<ModelMark/,
  );
  assert.doesNotMatch(source, /<ArrowUp \{\.\.\.previewIcon\(12\)\}/);
  assert.doesNotMatch(source, /<ArrowDown \{\.\.\.previewIcon\(12\)\}/);
});
