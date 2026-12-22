// Exercises the Explorer's public page against local Discovery and Collector responses.
import assert from 'node:assert/strict';
import test, { after, afterEach, before } from 'node:test';

import { modelHref } from '@gyblos/explorer/offers';
import { AGGREGATES } from '@gyblos/metrics-collector/constants';

import { startExplorer, type Explorer } from '../support/explorer-next';

const utcDay = (time: number) => new Date(time).toISOString().slice(0, 10);
const now = Date.now();
const activeDay = utcDay(now - AGGREGATES.dayMs);
const inactiveDay = utcDay(now - 2 * AGGREGATES.dayMs);

type State = 'empty' | 'populated' | 'unavailable';

const latency = {
  samples: 0,
  p50Ms: null,
  p95Ms: null,
  bucketsMs: [],
  counts: [],
};
const freeSide = {
  requests: { headline: 7, bilateral: 7, sellerOnly: 0, disputed: 0 },
  outcomes: { completed: 3, failed: 4, cancelled: 0 },
  successRate: 3 / 7,
  tokens: { input: 1, output: 2, reasoning: 0, reasoningUnknown: 0 },
  sellerLatency: { firstToken: latency, total: latency },
};

function windowBuckets(query: URLSearchParams, state: State, now: number) {
  const cuts = query.get('cuts')?.split(',').map(Number) ?? [];
  const points = [query.get('start'), ...cuts, query.get('end')].map(Number);
  return points.slice(1).map((end, index) => ({
    start: points[index]!,
    end,
    coverage: end > now ? 'partial' : 'final',
    free:
      state === 'populated' && utcDay(points[index]!) === activeDay
        ? freeSide
        : null,
  }));
}

const STATS = ['network', 'models', 'chain'].map((name) => `/stats/${name}`);

function stats(path: string, query: URLSearchParams, state: State) {
  const generatedAt = Date.now();
  const range = query.get('range') ? { range: query.get('range') } : {};
  if (query.has('start'))
    return {
      ...range,
      start: Number(query.get('start')),
      end: Number(query.get('end')),
      aggregatedAt: generatedAt,
      formulaVersion: AGGREGATES.formulaVersion,
      index: { backfillDone: true, updatedAt: generatedAt },
      buckets: windowBuckets(query, state, generatedAt),
      models: [],
    };
  const to = query.get('to');
  const from = query.get('from') ?? to;
  assert.ok(from && to, 'a complete-day read requests explicit UTC bounds');
  const days = [];
  for (
    let day = Date.parse(from);
    day <= Date.parse(to);
    day += AGGREGATES.dayMs
  )
    days.push({ day: utcDay(day), free: null, paid: null, demand: [] });
  return path === '/stats/network'
    ? { ...range, from, to, days, aggregatedAt: null, formulaVersion: null }
    : { ...range, from, to, models: [] };
}

function sources(state: State) {
  const generatedAt = Date.now();
  const modelId = 'qwen3-fixture-model';
  const model = {
    modelId,
    contextTokens: 4096,
    pricing: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
  };
  const models = state === 'populated' ? [model] : [];
  const payloads = new Map<string, unknown>([
    [
      '/models/catalog',
      {
        generatedAt,
        models: [
          {
            id: modelId,
            sellers: 1,
            family: 'qwen',
            lab: 'Alibaba · Qwen',
            source: 'rules',
            categories: [],
          },
        ],
      },
    ],
    [
      '/sellers',
      {
        next: null,
        sellers: [
          {
            catalog: {
              record: {
                nodeId: 'fixture-node',
                owner: 'fixture-owner',
                models,
              },
            },
          },
        ],
      },
    ],
    [
      '/network',
      {
        generatedAt,
        truncated: false,
        counts: { online: 1, total: 1, offline: 0, unpublished: 0 },
        nodes: [],
      },
    ],
    ['/uptime', { firstSeenAt: generatedAt, windows: [] }],
  ]);
  if (state === 'unavailable') return null;
  return (url: URL) =>
    STATS.includes(url.pathname)
      ? stats(url.pathname, url.searchParams, state)
      : payloads.get(url.pathname);
}

async function pageHtml(state: State) {
  const { pages, css } = await explorer.render(sources(state), [
    '/?range=7',
    '/sellers?range=7',
    '/stats?range=7',
  ]);
  const [overview = '', ...rest] = pages;
  return { overview, html: rest.join(''), css };
}

function tableFor(html: string, column: string) {
  const tables = html.matchAll(/<table\b[^>]*>(.*?)<\/table>/gs);
  for (const [, contents = ''] of tables) {
    const [head, body] = contents.split('<tbody>');
    if (head?.includes('>' + column + '<') && body !== undefined)
      return { head, body: body.replace(/<\/tbody>$/, '') };
  }
  assert.fail('Table missing: ' + column);
}

function emptyBody(html: string, column: string) {
  const { head, body } = tableFor(html, column);
  const firstRow = head.split('</tr>')[0] ?? '';
  const width = [...firstRow.matchAll(/<th\b[^>]*>/g)].reduce(
    (sum, [cell]) => sum + Number(/colSpan="(\d+)"/i.exec(cell)?.[1] ?? 1),
    0,
  );
  assert.equal(/colSpan="(\d+)"/i.exec(body)?.[1], String(width));
  return body;
}

let explorer: Explorer;
before(async () => {
  explorer = await startExplorer();
});
afterEach(() => explorer.settled());
after(() => explorer.close());

void test('Explorer pages expose one focusable main target after the first skip link', async () => {
  const { overview, html: directories } = await pageHtml('empty');
  const pages = [overview, ...directories.split(/(?=<!DOCTYPE html>)/i)];
  assert.equal(pages.length, 3);
  for (const html of pages) {
    assert.equal(html.match(/<main\b/g)?.length, 1);
    assert.equal(html.match(/\bid="main-content"/g)?.length, 1);
    const main = /<main\b[^>]*>(.*?)<\/main>/s.exec(html)?.[0];
    assert.ok(main);
    assert.equal(html.match(/<h1\b/g)?.length, 1);
    const heading = /<h1\b[^>]*>/.exec(main)?.[0];
    assert.ok(heading);
    assert.doesNotMatch(heading, /\b(?:hidden|sr-only)\b/);
    assert.match(main, /^<main\b[^>]*\bid="main-content"/);
    assert.match(main, /^<main\b[^>]*\btabindex="-1"/i);
    assert.doesNotMatch(main, /<(header|footer)\b/);
    const link = /<a\b[^>]*>(.*?)<\/a>/s.exec(html)?.[0];
    assert.ok(link);
    assert.match(link, /\bhref="#main-content"/);
    assert.match(link, />Skip to content<\/a>$/);
    assert.ok(html.indexOf(link) < html.indexOf('<header'));
    assert.ok(html.indexOf('</header>') < html.indexOf('<main'));
    assert.ok(html.indexOf('</main>') < html.indexOf('<footer'));
  }
});

void test('Explorer gives offerless Sellers and inactive Daily one spanning row each', async () => {
  const { html: empty } = await pageHtml('empty');
  assert.match(
    emptyBody(empty, 'Input / 1M'),
    /^<tr><td[^>]*\bexplorer-table-empty\b[^>]*\bcolSpan="\d+"[^>]*><span>No offers from online sellers\.<\/span><\/td><\/tr>$/i,
  );
  assert.match(
    emptyBody(empty, 'Seller first token p50'),
    /^<tr><td[^>]*\bexplorer-table-empty\b[^>]*\bcolSpan="\d+"[^>]*><span>No activity in this range\.<\/span><\/td><\/tr>$/i,
  );
});

void test('Explorer shows offer and active-day rows without empty rows', async () => {
  const { overview, html: populated, css } = await pageHtml('populated');
  const offers = tableFor(overview, 'Model / variant').body;
  assert.match(offers, /fixture-model/);
  assert.match(offers, /Alibaba · Qwen/);
  assert.match(offers, /href="\/sellers\/fixture-node/);
  assert.doesNotMatch(overview, />Details<|>Weeks</);
  const { head, body: sellers } = tableFor(populated, 'Input / 1M');
  assert.match(head, />First seen</);
  assert.doesNotMatch(populated, /Online since/);
  const daily = tableFor(populated, 'Seller first token p50').body;
  assert.match(sellers, /fixture-model/);
  assert.match(populated, /Last 7 complete UTC days/);
  assert.match(populated, /id="usage"/);
  assert.match(populated, /id="payments"/);
  assert.match(populated, /id="daily-on-chain"/);
  assert.doesNotMatch(
    populated,
    /aria-label="Daily breakdowns"|role="tablist"/,
  );
  assert.equal(daily.match(/<tr\b/g)?.length, 1);
  assert.ok(daily.includes(activeDay));
  assert.match(daily, />42\.9%<\/td>/);
  assert.ok(!daily.includes(inactiveDay));
  assert.doesNotMatch(sellers + daily, /colSpan=/i);
  const tables = [...populated.matchAll(/<table\b/g)];
  const edges = [
    ...populated.matchAll(
      /<\/table><\/div><div aria-hidden="true" class="explorer-table-edge"><\/div><\/div>/g,
    ),
  ];
  assert.ok(tables.length > 0);
  assert.equal(edges.length, tables.length);
  assert.doesNotMatch(populated, /Scroll horizontally|explorer-table-hint/);
  assert.match(css, /\.explorer-table-edge\s*\{[^}]*display:\s*none;/);
  assert.match(
    css,
    /\.explorer-table-scroll\[data-scrollable\]:not\(\[data-scroll-end\]\)\s*\+\s*\.explorer-table-edge\s*\{\s*display:\s*block;/,
  );
  assert.match(
    css,
    /@media\s*\(forced-colors:\s*active\)\s*\{\s*\.explorer-table-edge\s*\{\s*border-right:\s*3px double CanvasText;/,
  );
});

void test('Explorer keeps the unavailable panels when the sources fail', async () => {
  const { overview, html: unavailable } = await pageHtml('unavailable');
  assert.match(overview, /Receipt data unavailable/);
  assert.match(
    overview,
    />Current offers<\/h2><\/div><\/div><div[^>]*>Source unavailable\.<\/div>/,
  );
  assert.match(
    overview,
    />Latest operations<\/h2><\/div><\/div><div[^>]*>Source unavailable\.<\/div>/,
  );
  assert.match(
    unavailable,
    />Network<\/h2><\/div><\/div><div[^>]*>Source unavailable\.<\/div>/,
  );
  assert.match(
    unavailable,
    />Usage<\/h2><\/div><\/div><div[^>]*>Source unavailable\.<\/div>/,
  );
  assert.doesNotMatch(unavailable, /<table\b/);
});

void test('operation and address pages identify themselves and stay out of search indexes', async () => {
  const signature = '5'.repeat(88);
  const operation = `/transactions/7-${signature}-0`;
  const address = '/addresses/' + '1'.repeat(32);
  const { pages } = await explorer.render(sources('empty'), [
    operation,
    address,
  ]);
  const expected = [
    [operation, 'Operation 5555'],
    [address, 'Address 1111'],
  ] as const;
  for (const [index, [path, name]] of expected.entries()) {
    const html = pages[index] ?? '';
    const title = /<title>(.*?)<\/title>/.exec(html)?.[1] ?? '';
    const canonical = /<link rel="canonical" href="([^"]+)"/.exec(html)?.[1];
    assert.ok(title.startsWith(name), title);
    assert.equal(
      canonical,
      `https://explorer.gyblos.com${path}?network=devnet`,
    );
    assert.match(html, /<meta name="robots" content="noindex, follow"/);
  }
});

void test('seller and model pages publish the network they show', async () => {
  const model = {
    modelId: 'qwen3-fixture-model',
    variant: null,
    quantization: null,
  };
  const paths = [`/sellers/${'a'.repeat(64)}`, modelHref(model)];
  const { pages } = await explorer.render(sources('populated'), paths);
  for (const [index, path] of paths.entries()) {
    const html = pages[index] ?? '';
    const published = `https://explorer.gyblos.com${path}?network=devnet`;
    const canonical = /<link rel="canonical" href="([^"]+)"/.exec(html)?.[1];
    const shared = /<meta property="og:url" content="([^"]+)"/.exec(html)?.[1];
    assert.equal(canonical, published);
    assert.equal(shared, published);
  }
});
