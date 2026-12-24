import assert from 'node:assert/strict';
import test from 'node:test';

import { parseSellerWindow } from '@gyblos/explorer/collector-shape';
import { DISPLAY, SELLER_STATUS } from '@gyblos/explorer/constants';
import type { DiscoverySnapshot, Seller } from '@gyblos/explorer/discovery';
import {
  pageOf,
  queryHref,
  rangeHref,
  readQuery,
  txPager,
} from '@gyblos/explorer/paging';
import {
  missingSellerHistory,
  pagePath,
  sellerNodeId,
} from '@gyblos/explorer/seller-page';
import {
  buyerWait,
  SELLER_STATUS_LABELS,
  sellerFigures,
  sellerProfile,
  sellerTotals,
  unknownSeller,
} from '@gyblos/explorer/seller-profile';
import { dailyRequests } from '@gyblos/explorer/usage';

const NODE = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const OWNER = 'CQ3znZDWsSH6unNaov2aizowCueQPFozRUyRrMuyuJde';
const CURSOR = `140-${'5'.repeat(87)}-1`;
const PATH = `/sellers/${NODE}`;

void test('a seller page needs a NodeId of 64 lowercase hex characters', () => {
  assert.equal(sellerNodeId(NODE), NODE);
  for (const bad of [
    '',
    'A'.repeat(64),
    'a'.repeat(63),
    'a'.repeat(65),
    'g'.repeat(64),
    `${'a'.repeat(63)}/`,
  ])
    assert.equal(sellerNodeId(bad), null, bad);
});

void test('only the explorer and seller pages are page paths', () => {
  assert.equal(pagePath(PATH), PATH);
  for (const page of ['/', '/sellers', '/models', '/transactions', '/stats'])
    assert.equal(pagePath(page), page);
  for (const other of [`/sellers/${NODE}/x`, '/sellers/ABC', '/x'])
    assert.equal(pagePath(other), '/', other);
});

void test('seller page links stay on the seller page and keep every other parameter', () => {
  const query = readQuery(
    { range: '7', verified: '1', before: CURSOR, txPage: '2', modelsPage: '2' },
    PATH,
  );
  assert.equal(query.path, PATH);
  assert.equal(
    queryHref(query, { pages: { offline: 3 } }),
    `${PATH}?range=7&verified=1&before=${CURSOR}&offlinePage=3&modelsPage=2&txPage=2`,
  );
  assert.equal(queryHref(readQuery({}, PATH)), PATH);
  assert.equal(
    rangeHref('modelsPage=2&offlinePage=2&verified=1', 30, PATH),
    `${PATH}?range=30&verified=1`,
  );
  const pager = txPager(query, pageOf(Array(21).fill(1), 2));
  assert.ok(
    Object.values(pager?.hrefs ?? {}).every((href) =>
      href.startsWith(`${PATH}?`),
    ),
    JSON.stringify(pager),
  );
  assert.equal(
    queryHref({ ...query, path: '/' }, { pages: {}, before: null }),
    '/?range=7&verified=1&modelsPage=2',
  );
});

const side = (requests: number) => ({
  requests: {
    headline: requests,
    bilateral: requests,
    sellerOnly: 0,
    disputed: 0,
  },
  outcomes: { completed: requests, failed: 0, cancelled: 0 },
  successRate: requests ? 1 : null,
  tokens: { input: 1, output: 2, reasoning: 0, reasoningUnknown: 0 },
  sellerLatency: {
    firstToken: {
      samples: 0,
      p50Ms: null,
      p95Ms: null,
      bucketsMs: [],
      counts: [],
    },
  },
});
const DAYS = [{ day: '2026-11-21' }, { day: '2026-11-22' }];
const bucket = (day: string) => ({
  start: Date.parse(day),
  end: Date.parse(day) + 86_400_000,
  coverage: 'final',
});
const statsAnswer = () => ({
  nodeId: NODE,
  start: Date.parse('2026-11-21'),
  end: Date.parse('2026-11-23'),
  formulaVersion: 3,
  buckets: [
    { ...bucket('2026-11-21'), free: side(3), paid: null },
    {
      ...bucket('2026-11-22'),
      free: null,
      paid: side(6),
    },
  ],
  models: [
    {
      modelId: 'served-only',
      variant: null,
      quantization: null,
      free: side(3),
      paid: null,
    },
    {
      modelId: 'qwen3-0.6b',
      variant: null,
      quantization: 'q8',
      free: null,
      paid: side(6),
    },
  ],
});

const parseStats = (answer: ReturnType<typeof statsAnswer>) =>
  parseSellerWindow(answer, answer.buckets, DAYS);

void test('a seller stats window is checked at the boundary and names each bucket', () => {
  const stats = parseStats(statsAnswer());
  assert.equal(stats.days.length, 2);
  assert.deepEqual(dailyRequests(stats.days), [
    { day: '2026-11-21', free: 3, paid: 0 },
    { day: '2026-11-22', free: 0, paid: 6 },
  ]);
  assert.deepEqual(
    stats.models.map((model) => model.modelId),
    ['served-only', 'qwen3-0.6b'],
  );
  const broken = statsAnswer();
  Reflect.set(broken.buckets[0]!.free!.requests, 'headline', 'x');
  assert.throws(() => parseStats(broken));
  const unknownState = statsAnswer();
  Reflect.set(unknownState.buckets[0]!, 'coverage', 'later');
  assert.throws(() => parseStats(unknownState));
});

const waits = (...counts: number[]) => ({
  samples: counts.reduce((sum, value) => sum + value, 0),
  p50Ms: null,
  p95Ms: null,
  bucketsMs: [1000, 5000, 10_000],
  counts,
});

void test('the buyer wait of a seller is the median over all its models, paid and free apart', () => {
  const answer = statsAnswer();
  const [served, offered] = answer.models;
  Reflect.set(served!.free!, 'firstText', waits(3, 0, 0, 0));
  Reflect.set(offered!, 'free', { ...side(4), firstText: waits(0, 0, 4, 0) });
  Reflect.set(offered!.paid!, 'firstText', waits(0, 2, 0, 0));
  const stats = parseStats(answer);
  assert.equal(buyerWait(stats.models, 'free'), 10_000);
  assert.equal(buyerWait(stats.models, 'paid'), 5000);
  assert.deepEqual(sellerFigures(stats).buyerWait, {
    paid: { value: 5, kind: 'count', prefix: '< ', suffix: ' s' },
    free: { value: 10, kind: 'count', prefix: '< ', suffix: ' s' },
  });
});

void test('a seller without a buyer report has no buyer wait, never a zero', () => {
  const answer = statsAnswer();
  Reflect.set(answer.models[1]!.paid!, 'firstText', null);
  const stats = parseStats(answer);
  assert.equal(buyerWait(stats.models, 'free'), null);
  assert.equal(buyerWait(stats.models, 'paid'), null);
  assert.equal(sellerFigures(stats).buyerWait, null);
});

const offer = (
  modelId: string,
  quantization: string | null,
  price: string,
) => ({
  modelId,
  variant: null,
  quantization,
  contextTokens: 32_768,
  pricing: { inputAtomicPerMtok: price, outputAtomicPerMtok: price },
});
const listed = (nodeId: string, owner: string): Seller => ({
  nodeId,
  owner,
  models: [offer('qwen3-0.6b', 'q8', '10'), offer('offered-only', null, '0')],
  uptime: {
    firstSeenAt: 1000,
    windows: [
      { days: 1, ratio: 0.5 },
      { days: DISPLAY.weekWindow, ratio: 0.25 },
    ],
  },
});
const snapshot = (
  sellers: Seller[],
  nodes:
    { nodeId: string; state: 'online' | 'offline' | 'unpublished' }[] | null,
  name = 'Ada Lovelace',
): DiscoverySnapshot => ({
  generatedAt: 5000,
  sellers,
  network: nodes && {
    counts: { total: nodes.length, online: 0, offline: 0, unpublished: 0 },
    nodes: nodes.map((node) => ({
      ...node,
      firstSeenAt: 900,
      lastSeenAt: 4000,
      models: [],
      name: node.nodeId === NODE ? name : null,
      github: node.nodeId === NODE ? { account: 'octo', gist: 'abc' } : null,
    })),
    truncated: false,
    generatedAt: 5000,
  },
  datedAt: null,
  networkDatedAt: null,
  models: {},
  error: null,
});

void test('a seller profile drops a name shaped like an account, a badge or hidden characters', () => {
  for (const evil of ['@gyblos', 'alice ✓', 'ali​ce', '‮evil']) {
    const profile = sellerProfile(
      NODE,
      snapshot(
        [listed(NODE, OWNER)],
        [{ nodeId: NODE, state: 'online' }],
        evil,
      ),
    );
    assert.equal(profile.name, null, evil);
  }
});

void test('a seller profile joins the listed offer, the network status and the identity', () => {
  const online = sellerProfile(
    NODE,
    snapshot([listed(NODE, OWNER)], [{ nodeId: NODE, state: 'online' }]),
  );
  assert.deepEqual(
    [
      online.status,
      online.name,
      online.github,
      online.owner,
      online.ownerShared,
    ],
    ['online', 'Ada Lovelace', { account: 'octo', gist: 'abc' }, OWNER, false],
  );
  assert.deepEqual(
    [
      online.firstSeenAt,
      online.lastSeenAt,
      online.weekUptime,
      online.offers.length,
    ],
    [900, 4000, 0.25, 2],
  );
  const offline = sellerProfile(
    NODE,
    snapshot([], [{ nodeId: NODE, state: 'offline' }]),
  );
  assert.deepEqual(
    [offline.status, offline.owner, offline.weekUptime, offline.offers],
    ['offline', null, null, []],
  );
  assert.equal(sellerProfile(OTHER, snapshot([], [])).status, 'unknown');
  const stale = snapshot(
    [listed(NODE, OWNER)],
    [{ nodeId: NODE, state: 'offline' }],
  );
  assert.equal(sellerProfile(NODE, stale).status, 'offline');
  assert.equal(
    sellerProfile(NODE, { ...stale, networkDatedAt: 4000 }).status,
    'online',
  );
  const gone = snapshot([], [{ nodeId: NODE, state: 'online' }]);
  assert.equal(sellerProfile(NODE, gone).status, 'online');
  assert.equal(
    sellerProfile(NODE, { ...gone, networkDatedAt: 4000 }).status,
    'offline',
  );
  const listedOnly = sellerProfile(NODE, snapshot([listed(NODE, OWNER)], null));
  assert.deepEqual(
    [listedOnly.status, listedOnly.firstSeenAt, listedOnly.github],
    ['online', 1000, null],
  );
  const shared = sellerProfile(
    NODE,
    snapshot([listed(NODE, OWNER), listed(OTHER, OWNER)], null),
  );
  assert.equal(shared.ownerShared, true);
  assert.deepEqual(SELLER_STATUS_LABELS, {
    online: 'Online',
    offline: 'Offline',
    unpublished: 'Not published',
    [SELLER_STATUS.unknown]: 'Not in the index',
  });
});

void test('seller totals sum each side over the range', () => {
  const totals = sellerTotals(parseStats(statsAnswer()).days);
  assert.deepEqual(
    [totals.active.length, totals.free.requests, totals.paid.requests],
    [2, 3, 6],
  );
  assert.equal(totals.free.firstToken, null);
});

void test('a valid NodeId unknown to the index and without activity is not a seller page', () => {
  const stats = { ...parseStats(statsAnswer()), error: null };
  const idle = { days: [], models: [], error: null };
  const nobody = snapshot([], []);
  assert.equal(unknownSeller(OTHER, nobody, idle), true);
  assert.equal(unknownSeller(OTHER, nobody, stats), false);
  assert.equal(unknownSeller(OTHER, nobody, { ...idle, error: 'down' }), false);
  assert.equal(unknownSeller(OTHER, { ...nobody, error: 'down' }, idle), false);
  assert.equal(
    unknownSeller(
      NODE,
      snapshot([], [{ nodeId: NODE, state: 'offline' }]),
      idle,
    ),
    false,
  );
  assert.equal(unknownSeller(OTHER, snapshot([], null), idle), false);
  assert.equal(
    unknownSeller(OTHER, { ...nobody, networkDatedAt: 4000 }, idle),
    false,
  );
  assert.equal(unknownSeller(OTHER, { ...nobody, datedAt: 4000 }, idle), false);
  const partial = snapshot([], []);
  assert.equal(
    unknownSeller(
      OTHER,
      { ...partial, network: { ...partial.network!, truncated: true } },
      idle,
    ),
    false,
  );
  const quiet = parseSellerWindow(
    {
      ...statsAnswer(),
      buckets: [{ ...bucket('2026-11-21'), free: null, paid: null }],
      models: [],
    },
    [{ ...bucket('2026-11-21'), free: null, paid: null }],
    DAYS,
  );
  assert.equal(unknownSeller(OTHER, nobody, { ...quiet, error: null }), true);
});

void test('a seller is missing only when its complete history was read and is empty', () => {
  const empty = { hasPeriods: false, truncated: false, error: false };
  assert.equal(missingSellerHistory(empty), true);
  for (const known of [
    { ...empty, hasPeriods: true },
    { ...empty, truncated: true },
    { ...empty, error: true },
  ])
    assert.equal(missingSellerHistory(known), false);
});
