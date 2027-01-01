// Exercises the Explorer's public page against local Discovery and Collector responses.
import assert from 'node:assert/strict';
import test, { after, afterEach, before } from 'node:test';

import { modelHref } from '@gyblos/explorer/offers';

import { startExplorer, type Explorer } from '../support/explorer-next';
import { chartSources, sources, type State } from '../support/explorer-sources';

async function pageHtml(state: State) {
  const { pages } = await explorer.render(sources(state), [
    '/?range=7',
    '/sellers?range=7',
    '/stats?range=7',
  ]);
  const [overview = '', ...rest] = pages;
  return { overview, html: rest.join('') };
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

function assembled(html: string) {
  const parts = new Map<string, string>();
  const page = html.replace(
    /(?:<div hidden id="|<table hidden><t(?:r|body) id=")(S:\w+)">(.*?)(?:<\/div>|<\/t(?:r|body)><\/table>)(?=<script\b|<div hidden id="S:|<table hidden>)/gs,
    (_match, id: string, content: string) => {
      parts.set(id, content);
      return '';
    },
  );
  const places = new Map(
    [...html.matchAll(/\$R[CS]\("([^"]+)","([^"]+)"/g)].map(
      ([, first = '', second = '']) =>
        parts.has(first) ? [second, first] : [first, second],
    ),
  );
  const filled = (text: string): string =>
    text.replace(
      /<template id="([^"]+)"><\/template>/g,
      (template, place: string) => {
        const part = parts.get(places.get(place) ?? '');
        return part === undefined ? template : filled(part);
      },
    );
  return filled(page);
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
    assert.match(main, /<h1\b/);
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

void test('a list without rows is one sentence in a panel, with no header and no pager', async () => {
  const { overview, html: empty } = await pageHtml('empty');
  assert.match(overview, /<p[^>]*>No offers from online sellers\.<\/p>/);
  assert.match(empty, /<p[^>]*>No offers from online sellers\.<\/p>/);
  assert.match(empty, /<p[^>]*>No activity recorded in this range\.<\/p>/);
  assert.doesNotMatch(overview + empty, /<table\b|0 rows/);
  assert.doesNotMatch(overview + empty, /aria-label="[^"]* pages"/);
});

void test('Explorer shows offers and active days, as tables and as phone lists', async () => {
  const { overview, html: populated } = await pageHtml('populated');
  assert.match(overview, /qwen3-fixture-model/);
  assert.match(overview, /href="\/sellers\/fixture-node/);
  const { head, body: sellers } = tableFor(populated, 'Received');
  for (const column of ['Input', 'Output', 'Uptime, 7 days'])
    assert.ok(head.includes(column), column);
  assert.match(sellers, /fixture-model/);
  const { body: daily } = tableFor(populated, 'Paid to sellers');
  assert.equal(daily.match(/<tr\b/g)?.length, 1);
  assert.match(daily, />7</);
  assert.match(populated, /42\.9%/);
  for (const name of ['Sellers online', 'Day by day']) {
    assert.ok(populated.includes(`>${name}</caption>`), name);
    assert.match(populated, new RegExp(`<ul\\b[^>]*aria-label="${name}"`));
  }
});

void test('a range nobody measured shows no zero and no claim of inactivity', async () => {
  const others = sources('populated');
  const unmeasured = (url: URL) => {
    const payload = others?.(url);
    const answer = payload as { buckets?: object[] } | undefined;
    return answer?.buckets
      ? {
          ...answer,
          buckets: answer.buckets.map((bucket) => ({
            ...bucket,
            coverage: 'unknown',
            free: null,
          })),
        }
      : payload;
  };
  const model = {
    modelId: 'qwen3-fixture-model',
    variant: null,
    quantization: null,
  };
  const paths = ['/?range=7', '/models?range=7', `${modelHref(model)}?range=7`];
  const requests = (html: string) =>
    /Requests(?:<\/span>)*<\/dt><dd[^>]*>(.*?)<\/dd>/s
      .exec(html)?.[1]
      ?.replace(/<!--.*?-->|<[^>]+>/gs, '');
  const { pages } = await explorer.render(unmeasured, paths);
  const [home = '', models = '', detail = ''] = pages;
  assert.match(home, /No requests recorded in this range\./);
  const { body } = tableFor(models, 'Requests');
  assert.doesNotMatch(body, />0</);
  assert.equal(requests(detail), '–');
  const measured = await explorer.render(others, paths.slice(1));
  assert.match(tableFor(measured.pages[0] ?? '', 'Requests').body, />0</);
  assert.doesNotMatch(requests(measured.pages[1] ?? '') ?? '–', /–/);
});

void test('the sellers list counts the requests of each offer, and the seller page also those of a model it no longer offers', async () => {
  const nodeId = 'ab'.repeat(32);
  const others = sources('populated');
  const offer = (modelId: string) => ({
    modelId,
    contextTokens: 4096,
    pricing: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
  });
  const models = [offer('qwen3-fixture-new'), offer('qwen3-fixture-other')];
  const record = { nodeId, owner: 'fixture-owner', models };
  const answer = (url: URL) => {
    if (url.pathname === '/sellers')
      return { next: null, sellers: [{ catalog: { record } }] };
    if (url.pathname !== `/stats/sellers/${nodeId}`) return others?.(url);
    const stats = others?.(new URL('/stats/network' + url.search, url)) as {
      buckets: { free: { requests: object } | null }[];
    };
    const totals = stats.buckets.find((bucket) => bucket.free)?.free;
    const side = (headline: number) =>
      totals && headline
        ? { ...totals, requests: { ...totals.requests, headline } }
        : null;
    const served = (modelId: string, paid: number, free: number) => ({
      modelId,
      variant: null,
      quantization: null,
      paid: side(paid),
      free: side(free),
    });
    return {
      ...stats,
      models: [
        served('qwen3-fixture-new', 1, 0),
        served('qwen3-fixture-other', 0, 3),
        served('qwen3-fixture-retired', 1, 4),
      ],
      buckets: stats.buckets.map((bucket) => ({
        ...bucket,
        paid: bucket.free && {
          ...bucket.free,
          requests: { ...bucket.free.requests, headline: 2 },
        },
      })),
    };
  };
  const { pages } = await explorer.render(answer, [
    '/sellers?range=7',
    `/sellers/${nodeId}?range=7`,
  ]);
  const [list = '', detail = ''] = pages;
  const figures = (html = '') =>
    [
      ...html.matchAll(
        /title="(Paid|Free)".*?role="img" aria-label="([^"]*)"/gs,
      ),
    ].map(([, side, value]) => `${side} ${value}`);
  const { head, body } = tableFor(assembled(list), 'Received');
  const column = [...head.matchAll(/<th\b[^>]*>(.*?)<\/th>/gs)].findIndex(
    ([, label = '']) => label.includes('Requests'),
  );
  const counts = [...body.matchAll(/<tr\b[^>]*>(.*?)<\/tr>/gs)].map(
    ([, row = '']) =>
      figures([...row.matchAll(/<td\b[^>]*>(.*?)<\/td>/gs)][column]?.[1]),
  );
  const own = figures(
    /Requests(?:<\/span>)*<\/dt><dd[^>]*>(.*?)<\/dd>/s.exec(detail)?.[1],
  );
  assert.deepEqual(own, ['Paid 2', 'Free 7']);
  assert.deepEqual(counts, [['Paid 1'], ['Free 3']]);
});

void test('a seller page shows how long its buyers waited, never the times of the probe', async () => {
  const nodeId = 'ab'.repeat(32);
  const modelId = 'qwen3-fixture-model';
  const others = chartSources(modelId);
  const waits = (...counts: number[]) => ({
    samples: counts.reduce((sum, value) => sum + value, 0),
    p50Ms: null,
    p95Ms: null,
    bucketsMs: [1000, 5000, 20_000],
    counts,
  });
  const probe = [
    {
      modelId,
      variant: null,
      quantization: null,
      completed: 4,
      failed: 0,
      firstText: waits(0, 0, 4, 0),
      decode: null,
    },
  ];
  const buyerWait = async (firstText: ReturnType<typeof waits> | null) => {
    const { pages } = await explorer.render(
      (url: URL) => {
        if (url.pathname !== `/stats/sellers/${nodeId}`) return others(url);
        const stats = others(new URL('/stats/models' + url.search, url)) as {
          models: { free: object }[];
        };
        const models = stats.models.map((model) => ({
          ...model,
          free: { ...model.free, firstText },
        }));
        return { ...stats, models, probe };
      },
      [`/sellers/${nodeId}?range=7`],
    );
    return /Buyer wait(?:<\/span>)*<\/dt><dd[^>]*>(.*?)<\/dd>/s.exec(
      pages[0] ?? '',
    )?.[1];
  };
  assert.match(
    (await buyerWait(waits(0, 3, 0, 0))) ?? '',
    /aria-label="< 5 s"/,
  );
  assert.equal((await buyerWait(null))?.replaceAll(/<[^>]*>/g, ''), '–');
});

void test('payout totals say up to when the payouts were read, only while a channel can still pay', async () => {
  const nodeId = 'ab'.repeat(32);
  const others = sources('populated');
  const record = { nodeId, owner: '1'.repeat(32), models: [] };
  const readTo = (payoutsReadTo: number | null) => (url: URL) => {
    if (url.pathname === '/sellers')
      return { next: null, sellers: [{ catalog: { record } }] };
    if (url.pathname === '/stats/chain/txs')
      return {
        programId: '',
        treasury: '',
        transactions: [],
        next: null,
        total: 0,
        page: 1,
      };
    const payload = others?.(
      url.pathname.startsWith('/stats/sellers/')
        ? new URL('/stats/network' + url.search, url)
        : url,
    );
    if (url.pathname !== '/stats/chain') return payload;
    const answer = payload as { index: object };
    return { ...answer, index: { ...answer.index, payoutsReadTo } };
  };
  const paths = [
    '/?range=7&metric=paidOut',
    '/?range=7',
    '/stats?range=7',
    `/sellers/${nodeId}?range=7`,
  ];
  const notes = async (at: number | null) => {
    const { pages } = await explorer.render(readTo(at), paths);
    return pages.map((page) =>
      assembled(page)
        .replace(/<script\b.*?<\/script>/gs, '')
        .replace(/<!--.*?-->/gs, '')
        .match(/(?:Payouts )?read up to [^<]*/g),
    );
  };
  const recent = Date.now() - 30 * 60_000;
  const time = new Date(recent).toISOString().slice(11, 16);
  for (const [at, text] of [
    [recent, time],
    [Date.UTC(2026, 10, 20, 20, 31), '2026-11-20 20:31'],
  ] as const) {
    const own = [`Payouts read up to ${text}`];
    assert.deepEqual(await notes(at), [own, null, own, own]);
  }
  assert.deepEqual(await notes(null), [null, null, null, null]);
});

void test('a search never says "no match" while the network status cannot be read', async () => {
  const others = sources('populated');
  const without = (url: URL) =>
    url.pathname === '/network' ? undefined : others?.(url);
  const read = async (answer: (url: URL) => unknown) => {
    const { pages } = await explorer.render(answer, ['/search?q=offline']);
    return JSON.parse(pages[0] ?? '') as unknown;
  };
  assert.deepEqual(await read(without), { groups: [], complete: false });
  assert.deepEqual(await read((url) => others?.(url)), {
    groups: [],
    complete: true,
  });
});

void test('Explorer keeps the unavailable panels when the sources fail', async () => {
  const { overview, html: unavailable } = await pageHtml('unavailable');
  const panels = (html: string) =>
    html.match(
      /<span>Source unavailable\.[^<]*(?:<!--.*?-->[^<]*)*<\/span><\/p><button[^>]*><svg\b.*?<\/svg>Try again</gs,
    )?.length ?? 0;
  assert.equal(panels(overview), 4);
  assert.equal(panels(unavailable), 4);
  assert.doesNotMatch(overview + unavailable, /<table\b/);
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
    [operation, 'Transaction 5555'],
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
