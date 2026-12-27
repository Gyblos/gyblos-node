import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

import { isCurrentPage } from '@gyblos/explorer/layout';

void test('a page link is current on its page and on the pages under it, never by a shared prefix', () => {
  assert.equal(isCurrentPage('/', '/'), true);
  assert.equal(isCurrentPage('/sellers', '/'), false);
  assert.equal(isCurrentPage('/sellers', '/sellers'), true);
  assert.equal(isCurrentPage(`/sellers/${'a'.repeat(64)}`, '/sellers'), true);
  assert.equal(isCurrentPage('/models/qwen', '/models'), true);
  assert.equal(
    isCurrentPage('/transactions/95-signature-1', '/transactions') &&
      isCurrentPage('/channels/address', '/transactions'),
    true,
  );
  assert.equal(isCurrentPage('/stats/unknown', '/stats'), false);
  assert.equal(isCurrentPage('/sellersx', '/sellers'), false);
});

void test('the error page asks the server again instead of drawing the same failure', () => {
  const source = readFileSync(
    resolve(import.meta.dirname, '../apps/explorer/app/error.tsx'),
    'utf8',
  );
  assert.match(source, /onClick=\{retry\}/);
  assert.doesNotMatch(source, /\breset\b/);
});

void test('old content dims while a query change loads, and never moves with reduced motion', () => {
  const read = (path: string) =>
    readFileSync(
      resolve(import.meta.dirname, '../apps/explorer', path),
      'utf8',
    );
  assert.match(read('components/query-region.tsx'), /aria-busy=\{pending\}/);
  const css = read('app/globals.css');
  assert.match(
    css,
    /\[data-query-region\]\[aria-busy='true'\] \[data-surface\] \{\s*opacity:/,
  );
  assert.match(
    css,
    /prefers-reduced-motion: reduce\) \{[\s\S]*animation: none !important;\s*transition: none !important;/,
  );
});
