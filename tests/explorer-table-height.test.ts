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
  const busyEffect = effects.find(
    (effect) =>
      effect.includes('.minHeight') && effect.includes('offsetHeight'),
  );
  assert.ok(busyEffect, 'the busy effect must reserve the current height');
  const cleanup = busyEffect.match(/return \(\) => \{([\s\S]*?)\};/);
  const cleanupBody = cleanup?.[1];
  if (!cleanupBody) assert.fail('the busy effect must return a cleanup');
  assert.ok(
    cleanupBody.includes("removeProperty('min-height')") &&
      !cleanupBody.includes('minHeight ='),
    'the busy effect cleanup must remove the temporary min-height',
  );
});
