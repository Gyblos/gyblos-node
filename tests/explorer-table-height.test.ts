import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const source = readFileSync(
  resolve(import.meta.dirname, '../apps/explorer/components/query-region.tsx'),
  'utf8',
);

void test('paged surfaces release the pending min-height when navigation finishes', () => {
  const start = source.indexOf('export function PagedSurface');
  const end = source.indexOf('export function QueryRegion');
  assert.ok(start >= 0 && end > start, 'PagedSurface is missing');
  const surface = source.slice(start, end);
  const effects =
    surface.match(/useLayoutEffect\([\s\S]*?\}, \[busy\]\);/g) ?? [];
  assert.ok(
    effects.some(
      (effect) =>
        effect.includes('.minHeight') &&
        effect.includes("removeProperty('min-height')") &&
        effect.includes('return () =>'),
    ),
    'the busy effect must return a cleanup that removes the temporary min-height',
  );
});
