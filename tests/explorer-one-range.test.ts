import assert from 'node:assert/strict';
import test from 'node:test';

import { PAGES, PAGING, RANGE } from '@gyblos/explorer/constants';
import {
  canonicalPageHref,
  directoryHref,
  movedHomeHref,
  queryHref,
  rangeHref,
  readQuery,
} from '@gyblos/explorer/paging';

void test('a page has one range and old section ranges become it', () => {
  for (const param of RANGE.legacyParams) {
    assert.equal(
      canonicalPageHref({ [param]: '7' }, PAGES.stats),
      '/stats?range=7',
      param,
    );
    assert.equal(
      canonicalPageHref({ range: '30', [param]: '24h' }, PAGES.models),
      '/models?range=24h',
      param,
    );
  }
  assert.equal(canonicalPageHref({ range: '7' }, PAGES.stats), null);
  assert.equal(canonicalPageHref({ usageRange: 'all' }, '/stats'), '/stats');
  assert.equal(canonicalPageHref({ usageRange: 'junk' }, '/stats'), '/stats');
  assert.equal(readQuery({ modelsRange: '7' }, PAGES.models).days, 7);
});

void test('changing the range keeps the filters and returns to the first page', () => {
  assert.equal(
    rangeHref('verified=1&sellersPage=2&sellersSort=input', 7, PAGES.sellers),
    '/sellers?range=7&verified=1&sellersSort=input',
  );
  assert.equal(
    rangeHref('metric=requests&range=7', 'all', PAGES.network),
    '/?metric=requests',
  );
  assert.equal(
    directoryHref(
      PAGES.models,
      readQuery({ range: '7', free: '1' }, '/sellers'),
    ),
    '/models?range=7',
  );
});

void test('the sellers list filters by verified or free, never both', () => {
  assert.equal(readQuery({ free: '1' }, PAGES.sellers).free, true);
  assert.equal(readQuery({ free: 'yes' }, PAGES.sellers).free, false);
  const both = readQuery({ free: '1', verified: '1' }, PAGES.sellers);
  assert.deepEqual([both.verified, both.free], [true, false]);
  assert.equal(
    queryHref(readQuery({ verified: '1' }, PAGES.sellers), {
      verified: false,
      free: true,
    }),
    '/sellers?free=1',
  );
});

void test('every list shows 20 rows per page', () => {
  assert.equal(PAGING.rowsPerPage, 20);
});

void test('old home links to a table open the page that has it now', () => {
  assert.equal(movedHomeHref({ txPage: '2' }), '/transactions?txPage=2');
  assert.equal(movedHomeHref({ modelsRange: '7' }), '/models?modelsRange=7');
  assert.equal(movedHomeHref({ range: '7' }), null);
});
