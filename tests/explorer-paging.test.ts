import assert from 'node:assert/strict';
import test from 'node:test';

import { getTransactionTable } from '@gyblos/explorer/chain-txs';
import { operationBefore } from '@gyblos/explorer/chain-txs-shape';
import { NETWORKS } from '@gyblos/explorer/config';
import {
  CATEGORY_FILTER,
  CHAIN_TXS,
  PAGES,
  PAGING,
  TX_TYPE,
} from '@gyblos/explorer/constants';
import {
  canonicalPageHref,
  categoryHref,
  movedHomeHref,
  pageOf,
  pageRedirect,
  parsePage,
  queryHref,
  rangeHref,
  readQuery,
  sortedRows,
  sortHref,
  tablePage,
  tablePager,
  txPager,
  typeHref,
} from '@gyblos/explorer/paging';
import { sellerHref } from '@gyblos/explorer/seller-identity';
import { CHAIN_TX_PAGE } from '@gyblos/metrics-collector/constants';

const SIGNATURE =
  '5'.repeat(30) + 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
const CURSOR = `140-${SIGNATURE}-1`;
const OLDER = `120-${SIGNATURE}-0`;
const rows = (total: number) => Array.from({ length: total }, (_, i) => i + 1);

void test('a page parameter is a positive whole number, anything else is page 1', () => {
  assert.equal(parsePage('3'), 3);
  for (const value of [
    undefined,
    '',
    '0',
    '-2',
    '1.5',
    '02',
    'abc',
    '9'.repeat(PAGING.maxPageDigits + 1),
    ['2', '3'],
  ])
    assert.equal(parsePage(value), 1, String(value));
});

void test('a table shows 20 rows per page and an out-of-range page falls back to page 1', () => {
  assert.equal(PAGING.rowsPerPage, 20);
  const second = pageOf(rows(45), 2);
  assert.deepEqual(second.rows, rows(40).slice(20));
  assert.deepEqual(
    [second.page, second.pages, second.total, second.first, second.last],
    [2, 3, 45, 21, 40],
  );
  const last = pageOf(rows(45), 3);
  assert.deepEqual([last.first, last.last, last.rows.length], [41, 45, 5]);
  const beyond = pageOf(rows(45), 4);
  assert.deepEqual([beyond.page, beyond.first, beyond.last], [1, 1, 20]);
  const empty = pageOf([], 2);
  assert.deepEqual(
    [empty.page, empty.pages, empty.first, empty.last],
    [1, 1, 0, 0],
  );
});

void test('the query reads every table page and drops invalid values', () => {
  const query = readQuery({
    range: '7',
    verified: '1',
    before: CURSOR,
    sellersPage: '2',
    modelsPage: 'x',
    channelsPage: ['2', '3'],
    txPage: '3',
  });
  assert.deepEqual(query, {
    path: '/',
    days: 7,
    sorts: {},
    verified: true,
    free: false,
    before: CURSOR,
    pages: { sellers: 2, transactions: 3 },
  });
  assert.deepEqual(readQuery(new URLSearchParams('txPage=4')).pages, {
    transactions: 4,
  });
});

void test('every link keeps the range, the filter, the cursor and the other tables pages', () => {
  const query = readQuery({
    range: '30',
    verified: '1',
    before: CURSOR,
    sellersPage: '2',
    offlinePage: '3',
    txPage: '2',
  });
  assert.equal(
    queryHref(query, { pages: { models: 4 } }),
    `/?range=30&verified=1&before=${CURSOR}&sellersPage=2&offlinePage=3&modelsPage=4&txPage=2`,
  );
  assert.equal(
    queryHref(query, { pages: { sellers: 1 } }),
    `/?range=30&verified=1&before=${CURSOR}&offlinePage=3&txPage=2`,
  );
  assert.equal(
    queryHref(query, { before: null }),
    '/?range=30&verified=1&sellersPage=2&offlinePage=3',
  );
  assert.equal(queryHref(readQuery({})), '/');
  for (const param of Object.values(PAGING.params))
    assert.ok(
      queryHref(readQuery({ before: CURSOR, [param]: '2' })).includes(
        `${param}=2`,
      ),
      param,
    );
});

void test('a table pager links the pages next to it to its table, keeping the other parameters', () => {
  const query = readQuery({ range: '7', offlinePage: '2' });
  const single = tablePager(query, 'models', pageOf(rows(5), 1));
  assert.equal(single?.rows, '1–5 of 5');
  assert.equal(single?.pages, 1);
  const models = `#${PAGING.anchors.models}`;
  const first = tablePager(query, 'models', pageOf(rows(1200), 1));
  assert.deepEqual(
    [first?.rows, first?.page, first?.pages],
    ['1–20 of 1,200', 1, 60],
  );
  assert.deepEqual(Object.keys(first?.hrefs ?? {}).map(Number), [2]);
  assert.equal(
    first?.hrefs[2],
    `/?range=7&offlinePage=2&modelsPage=2${models}`,
  );
  const anchor = `#${PAGING.anchors.offline}`;
  const middle = tablePager(query, 'offline', pageOf(rows(45), 2));
  assert.deepEqual(middle?.hrefs, {
    1: `/?range=7${anchor}`,
    3: `/?range=7&offlinePage=3${anchor}`,
  });
  assert.deepEqual(
    [middle?.rows, middle?.previousLabel, middle?.nextLabel],
    ['21–40 of 45', 'Previous', 'Next'],
  );
});

void test('an out-of-range page is replaced by the canonical URL without it', () => {
  const query = readQuery({ range: '7', modelsPage: '9', offlinePage: '2' });
  assert.equal(
    pageRedirect(query, 'models', tablePage(query, 'models', rows(3))),
    '/?range=7&offlinePage=2',
  );
  assert.equal(
    pageRedirect(query, 'offline', tablePage(query, 'offline', rows(30))),
    null,
  );
  assert.equal(
    pageRedirect(query, 'sellers', tablePage(query, 'sellers', rows(3))),
    null,
  );
});

void test('a partial source never rewrites a table page', () => {
  const query = readQuery({ modelsPage: '3' });
  const page = tablePage(query, 'models', rows(21));
  assert.equal(pageRedirect(query, 'models', page, false), null);
  assert.equal(pageRedirect(query, 'models', page, true), '/');
  assert.equal(pageRedirect(query, 'models', page), '/');
});

void test('an invalid page parameter is dropped from the URL', () => {
  assert.equal(
    canonicalPageHref({ range: '7', modelsPage: 'abc' }),
    '/?range=7',
  );
  assert.equal(canonicalPageHref({ modelsPage: ['2', '3'] }), '/');
  assert.equal(
    canonicalPageHref({ offlinePage: '1', sellersPage: '2' }),
    '/?sellersPage=2',
  );
  assert.equal(canonicalPageHref({ txPage: '2' }), null);
  assert.equal(canonicalPageHref({ sellersPage: '2', other: 'x' }), null);
  assert.equal(canonicalPageHref({ before: CURSOR, txPage: '2' }), null);
  assert.equal(canonicalPageHref({}), null);
});

void test('operations show the real last page and link back to the immediately preceding page', () => {
  assert.equal(CHAIN_TXS.pageRows, PAGING.rowsPerPage);
  assert.ok(CHAIN_TXS.pageRows <= CHAIN_TX_PAGE.maxLimit);
  const pager = txPager(
    readQuery({ before: OLDER, txPage: '3' }),
    pageOf(rows(43), 3),
  );
  assert.equal(pager.rows, '41–43 of 43');
  assert.equal(pager.pages, 3);
  assert.match(pager.hrefs[2] ?? '', /txPage=2/);
  assert.ok(!pager.hrefs[2]?.includes('before='));
  assert.equal(txPager(readQuery({}), pageOf([], 1)).pages, 1);
});

void test('a seller links to its own page by NodeId', () => {
  assert.equal(sellerHref('a'.repeat(64)), `/sellers/${'a'.repeat(64)}`);
});

void test('a sortable column cycles highest first, lowest first and unsorted, back on page 1', () => {
  const query = readQuery({ sellersPage: '2', modelsSort: '-input' });
  const anchor = `#${PAGING.anchors.sellers}`;
  assert.equal(
    sortHref(query, 'sellers', 'output'),
    `/?sellersSort=-output&modelsSort=-input${anchor}`,
  );
  const desc = readQuery({ sellersSort: '-output' });
  assert.equal(
    sortHref(desc, 'sellers', 'output'),
    `/?sellersSort=output${anchor}`,
  );
  const asc = readQuery({ sellersSort: 'output' });
  assert.equal(sortHref(asc, 'sellers', 'output'), `/${anchor}`);
  const offline = `#${PAGING.anchors.offline}`;
  assert.equal(
    sortHref(readQuery({}), 'offline', 'lastSeen', true),
    `/?offlineSort=lastSeen${offline}`,
  );
  assert.equal(
    sortHref(
      readQuery({ offlineSort: 'lastSeen' }),
      'offline',
      'lastSeen',
      true,
    ),
    `/?offlineSort=-lastSeen${offline}`,
  );
  assert.equal(
    sortHref(
      readQuery({ offlineSort: '-lastSeen' }),
      'offline',
      'lastSeen',
      true,
    ),
    `/${offline}`,
  );
  assert.equal(canonicalPageHref({ modelsRange: '7.0' }), '/');
  assert.equal(canonicalPageHref({ sellersSort: 'owner' }), '/');
  assert.equal(canonicalPageHref({ sellersSort: '-uptimeDay' }), '/');
  assert.equal(canonicalPageHref({ sellersSort: '-uptime' }), null);
  const rows = [{ v: 2 }, { v: null }, { v: 9 }, { v: 4 }];
  const by = { value: (row: { v: number | null }) => row.v };
  assert.deepEqual(
    sortedRows(rows, { key: 'value', desc: true }, by).map((row) => row.v),
    [9, 4, 2, null],
  );
  assert.deepEqual(
    sortedRows(rows, { key: 'value', desc: false }, by).map((row) => row.v),
    [2, 4, 9, null],
  );
  assert.equal(sortedRows(rows, undefined, by), rows);
});

void test('a home link to a table that moved to its own page redirects there with its parameters', () => {
  assert.equal(movedHomeHref({ modelsPage: '2' }), '/models?modelsPage=2');
  assert.equal(
    movedHomeHref({ before: CURSOR, txPage: '2', verified: '1' }),
    `/transactions?before=${CURSOR}&txPage=2&verified=1`,
  );
  assert.equal(movedHomeHref({ usageRange: '7' }), '/stats?usageRange=7');
  assert.equal(movedHomeHref({ offlinePage: '3' }), '/sellers?offlinePage=3');
  assert.equal(movedHomeHref({ overviewRange: '7', verified: '1' }), null);
  assert.equal(movedHomeHref({}), null);
  assert.deepEqual(PAGING.sortKeys.models, ['input', 'output', 'context']);
});

void test('an operation opens the indexed instruction through the exclusive collector cursor', () => {
  assert.equal(operationBefore(CURSOR), `140-${SIGNATURE}-2`);
  assert.equal(operationBefore('invalid'), null);
});

void test('legacy 90-day bookmarks become All while retaining the surrounding page state', () => {
  assert.equal(
    canonicalPageHref({ range: '90', verified: '1' }),
    '/?verified=1',
  );
  assert.equal(
    canonicalPageHref(
      { range: '7', modelsRange: '90', modelsPage: '2' },
      '/models',
    ),
    '/models?modelsPage=2',
  );
  assert.equal(readQuery({}).days, 'all');
});

void test('a cold deep link reads one operation page and its recipient-scoped total', async (t) => {
  const urls: URL[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    urls.push(new URL(input));
    return Response.json({
      programId: 'program',
      treasury: 'treasury',
      total: 100001,
      page: 5001,
      next: null,
      transactions: [
        {
          signature: SIGNATURE,
          instructionIndex: 0,
          slot: 100,
          blockTime: null,
          kind: 'open',
          channel: 'channel',
          recipients: [],
          amountAtomic: '1',
        },
      ],
    });
  });
  const table = await getTransactionTable(
    readQuery({ txPage: '5001' }),
    { recipient: 'recipient' },
    NETWORKS.devnet,
  );
  assert.equal(urls.length, 1);
  assert.equal(urls[0]?.searchParams.get('page'), '5001');
  assert.equal(urls[0]?.searchParams.get('recipient'), 'recipient');
  assert.equal(table.pager.page, 5001);
  assert.equal(table.pager.pages, 5001);
  assert.equal(table.transactions[0]?.signature, SIGNATURE);
});

void test('saved operation links retain their cursor when newer rows shift numbered pages', async (t) => {
  const urls: URL[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    urls.push(new URL(input));
    return Response.json({
      programId: 'program',
      treasury: 'treasury',
      total: 0,
      page: 1,
      transactions: [],
      next: null,
    });
  });
  await getTransactionTable(
    readQuery({ before: CURSOR, txPage: '2' }),
    {},
    NETWORKS.devnet,
  );
  assert.equal(urls.length, 1);
  assert.equal(urls[0]?.searchParams.get('before'), CURSOR);
  assert.equal(urls[0]?.searchParams.has('page'), false);
});

void test('the transaction type is read on its page only, kept by the pager and reset by a new choice', () => {
  const at = PAGES.transactions;
  const query = readQuery({ type: 'payout', range: '7', txPage: '3' }, at);
  assert.equal(query.type, 'payout');
  assert.equal(queryHref(query), `${at}?type=payout&range=7&txPage=3`);
  for (const value of ['distribute', '', ['payout', 'deposit'], undefined])
    assert.equal(readQuery({ type: value }, at).type, undefined);
  assert.equal(readQuery({ type: 'payout' }, PAGES.models).type, undefined);
  const search = `type=payout&range=7&txPage=3&before=${CURSOR}`;
  assert.equal(typeHref(search, 'deposit'), `${at}?type=deposit&range=7`);
  assert.equal(typeHref(search, null), `${at}?range=7`);
  assert.equal(rangeHref(search, 30, at), `${at}?type=payout&range=30`);
  assert.equal(canonicalPageHref({ type: 'other' }, at), at);
  assert.equal(canonicalPageHref({ type: 'payout' }, at), null);
  assert.equal(TX_TYPE.param, 'type');
});

void test('a filtered list asks the collector for the type and the start of the range', async (t) => {
  const urls: URL[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    urls.push(new URL(input));
    return urls.length === 1
      ? Response.json({}, { status: 503 })
      : Response.json({
          programId: 'program',
          treasury: 'treasury',
          transactions: [],
          next: null,
        });
  });
  const start = Date.UTC(2026, 11, 1);
  const table = await getTransactionTable(
    readQuery({}, PAGES.transactions),
    { kind: 'payout', start },
    NETWORKS.devnet,
  );
  assert.equal(table.error, null);
  assert.equal(urls.length, 2);
  for (const { searchParams } of urls) {
    assert.equal(searchParams.get('kind'), 'payout');
    assert.equal(searchParams.get('start'), String(start));
  }
});

void test('the models category is read from the URL, kept by table links and reset to page 1 when it changes', () => {
  assert.equal(CATEGORY_FILTER.param, 'category');
  const query = readQuery(
    {
      category: 'coding',
      modelsPage: '2',
      modelsRange: '7',
      modelsSort: '-input',
    },
    PAGES.models,
  );
  assert.equal(query.category, 'coding');
  for (const value of [
    undefined,
    '',
    'poetry',
    'Coding',
    ['coding', 'general'],
  ])
    assert.equal(
      readQuery({ category: value }, PAGES.models).category,
      undefined,
      String(value),
    );
  assert.equal('category' in readQuery({}, PAGES.models), false);
  assert.equal(readQuery({ category: 'coding' }).category, undefined);
  const anchor = `#${PAGING.anchors.models}`;
  assert.equal(
    tablePager(query, 'models', pageOf(rows(45), 2)).hrefs[3],
    `/models?category=coding&range=7&modelsPage=3&modelsSort=-input${anchor}`,
  );
  assert.equal(
    sortHref(query, 'models', 'output'),
    `/models?category=coding&range=7&modelsSort=-output${anchor}`,
  );
  assert.equal(
    rangeHref('category=coding&modelsPage=2', 30, PAGES.models),
    '/models?category=coding&range=30',
  );
  const search = 'category=coding&modelsPage=2&modelsRange=7&modelsSort=-input';
  assert.equal(
    categoryHref(search, 'reasoning'),
    '/models?category=reasoning&range=7&modelsSort=-input',
  );
  assert.equal(categoryHref(search, null), '/models?range=7&modelsSort=-input');
  assert.equal(
    canonicalPageHref({ category: 'poetry', modelsPage: '2' }, PAGES.models),
    '/models?modelsPage=2',
  );
  assert.equal(canonicalPageHref({ category: 'coding' }, PAGES.models), null);
  assert.equal(canonicalPageHref({ category: 'poetry' }), null);
});
