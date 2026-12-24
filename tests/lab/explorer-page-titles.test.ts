import assert from 'node:assert/strict';
import test, { after, afterEach, before } from 'node:test';

import { PAGE_LINKS } from '@gyblos/explorer/constants';
import { modelHref } from '@gyblos/explorer/offers';

import { startExplorer, type Explorer } from '../support/explorer-next';
import { chartSources, sources } from '../support/explorer-sources';

const NODE = 'a'.repeat(64);
const SIGNATURE = '5'.repeat(88);
const ADDRESS = '1'.repeat(32);
const MODEL = {
  modelId: 'qwen3-fixture-model',
  variant: null,
  quantization: null,
};

const text = (html: string) => html.replace(/<!--.*?-->|<[^>]+>/gs, '').trim();
function heading(html: string) {
  const found = /<h1\b[^>]*>(.*?)<\/h1>/s.exec(html)?.[1];
  assert.ok(found, 'the page has a title');
  return found;
}
const sections = (html: string) =>
  [...html.matchAll(/<h2\b[^>]*>(.*?)<\/h2>/gs)].map(([, inner = '']) =>
    text(inner),
  );

let explorer: Explorer;
before(async () => {
  explorer = await startExplorer();
});
afterEach(() => explorer.settled());
after(() => explorer.close());

void test('a list page is titled like its menu entry and no section repeats it', async () => {
  const { pages } = await explorer.render(
    sources('populated'),
    PAGE_LINKS.map(({ href }) => href),
  );
  for (const [index, { label }] of PAGE_LINKS.entries()) {
    const html = pages[index] ?? '';
    assert.equal(text(heading(html)), label);
    assert.ok(!sections(html).includes(label), label);
  }
});

void test('a detail page names its list above its title, as the only link back to it', async () => {
  const cases = [
    [`/sellers/${NODE}`, 'aaaa…aaaa', 'Sellers', '/sellers'],
    [modelHref(MODEL), 'qwen3-fixture-model', 'Models', '/models'],
    [
      `/transactions/7-${SIGNATURE}-0`,
      'Transaction',
      'Transactions',
      '/transactions',
    ],
    [
      `/channels/${ADDRESS}`,
      'Payment channel',
      'Transactions',
      '/transactions',
    ],
    [`/addresses/${ADDRESS}`, '111111…111111', null, null],
  ] as const;
  const { pages } = await explorer.render(
    sources('populated'),
    cases.map(([path]) => path),
  );
  for (const [index, [path, name, label, list]] of cases.entries()) {
    const html = pages[index] ?? '';
    assert.equal(text(heading(html)), name, path);
    const before = /<main\b[^>]*>(.*?)<h1\b/s.exec(html)?.[1] ?? '';
    const [link] = before.match(/<a\b[^>]*>.*?<\/a>/gs) ?? [];
    assert.equal(link ? text(link) : null, label, path);
    assert.equal(/href="([^"?]+)/.exec(link ?? '')?.[1] ?? null, list, path);
    assert.doesNotMatch(html, /All (?:sellers|models|transactions) →/, path);
  }
});

void test('a channel address opens the channel page, from its address page and from the search', async () => {
  const PAYEE = '1'.repeat(31) + '2';
  const SHARED = '3'.repeat(87);
  const LONG = '1'.repeat(31) + '3';
  const row = {
    slot: 7,
    instructionIndex: 0,
    blockTime: Date.UTC(2026, 11, 20),
    channel: ADDRESS,
    recipients: [PAYEE],
    split: null,
    batched: false,
  };
  const transactions = [
    {
      ...row,
      signature: SHARED,
      kind: 'distribute',
      amountAtomic: '2900000',
      split: {
        paidOut: '2900000',
        gyblosFees: '0',
        programTreasury: '0',
        refunded: '100000',
        channels: 3,
        unclassified: '0',
      },
    },
    {
      ...row,
      signature: '4'.repeat(87),
      kind: 'open',
      amountAtomic: '1000000',
    },
  ];
  const others = sources('populated');
  const asked: (string | null)[] = [];
  const answer = (url: URL) => {
    if (url.pathname === '/stats/chain/channels')
      return { payer: ADDRESS, total: 0, page: 1, channels: [] };
    if (url.pathname !== '/stats/chain/txs') return others?.(url);
    const channel = url.searchParams.get('channel');
    asked.push(channel);
    return {
      programId: PAYEE,
      treasury: PAYEE,
      transactions:
        channel === ADDRESS
          ? transactions
          : channel === LONG
            ? [{ ...transactions[1], channel: LONG }]
            : [],
      total: 0,
      page: 1,
      next: channel === LONG ? `7-${SHARED}-0` : null,
    };
  };
  const { pages } = await explorer.render(answer, [
    `/channels/${ADDRESS}`,
    `/addresses/${ADDRESS}`,
    `/search?q=${ADDRESS}`,
    '/search?q=1111',
    `/channels/${LONG}`,
  ]);
  const [channel = '', address = '', found = '', part = '', long = ''] = pages;
  for (const html of [channel, address]) {
    assert.equal(text(heading(html)), '$1.00 deposited');
    const main = /<main\b[^>]*>(.*?)<\/main>/s.exec(html)?.[1] ?? '';
    assert.match(main, /Several channels/);
    assert.doesNotMatch(main, /\$2\.9/);
    assert.match(main, /sr-only">Paid out/);
  }
  assert.match(found, new RegExp(`"href":"/channels/${ADDRESS}"`));
  assert.doesNotMatch(part, /\/channels\//);
  assert.deepEqual(asked.slice(-3), [ADDRESS, null, LONG]);
  assert.doesNotMatch(channel, /The latest/);
  assert.match(text(long), /The latest 1 transactions of this channel/);
});

void test('Network sections link once to their full list', async () => {
  const { pages } = await explorer.render(sources('populated'), ['/']);
  const [html = ''] = pages;
  for (const list of ['sellers', 'models', 'transactions'])
    assert.equal(
      html.match(new RegExp(`<a\\b[^>]*>All ${list}`, 'g'))?.length,
      1,
      list,
    );
});

void test('a table that fits one page has no pager', async () => {
  const { pages } = await explorer.render(sources('populated'), ['/sellers']);
  const [html = ''] = pages;
  assert.match(html, /qwen3-fixture-model/);
  assert.doesNotMatch(html, /aria-label="Sellers online pages"|Rows 1–1/);
});

void test('an unknown address answers 404 inside the page frame with a way back', async () => {
  const { pages } = await explorer.render(sources('populated'), ['/no'], 404);
  const [html = ''] = pages;
  assert.equal(text(heading(html)), 'Page not found');
  assert.match(html, /<nav\b[^>]*aria-label="Explorer"/);
  const main = /<main\b[^>]*>(.*?)<\/main>/s.exec(html)?.[1] ?? '';
  assert.match(main, /<a\b[^>]*href="\/"[^>]*><svg\b.*?<\/svg>Network<\/a>/s);
});

void test('a missing seller, transaction, address or model answers 404 and names what is missing', async () => {
  const expected = [
    ['/sellers/nobody', 'Seller not found', '/sellers', 'All sellers'],
    [
      '/transactions/nothing',
      'Transaction not found',
      '/transactions',
      'All transactions',
    ],
    ['/channels/x', 'Channel not found', '/transactions', 'All transactions'],
    ['/addresses/x', 'Address not found', '/', 'Network'],
    ['/models/nothing', 'Model not found', '/models', 'All models'],
  ] as const;
  const { pages } = await explorer.render(
    sources('populated'),
    expected.map(([path]) => path),
    404,
  );
  for (const [index, [path, title, href, list]] of expected.entries()) {
    const html = pages[index] ?? '';
    assert.ok(html.includes(title), path);
    const links = html
      .replaceAll('\\"', '"')
      .match(
        new RegExp(
          `"href":"${href}"[^}]*"children":\\[(?:(?!"href").)*?,"${list}"\\]`,
          'gs',
        ),
      );
    const siteMissingPage = href === '/' ? 1 : 0;
    assert.equal(links?.length, 1 + siteMissingPage, path);
  }
});

void test('every menu and footer link shows an icon and keeps its name', async () => {
  const { pages } = await explorer.render(sources('populated'), ['/']);
  const [html = ''] = pages;
  const named = (region: string) =>
    [...region.matchAll(/<a\b([^>]*)>(.*?)<\/a>/gs)].map(
      ([, attributes = '', inner = '']) => {
        const name =
          /aria-label="([^"]+)"/.exec(attributes)?.[1] ?? text(inner);
        assert.match(inner, /<svg\b[^>]*aria-hidden="true"/, name);
        return name;
      },
    );
  const [footer = ''] = /<footer\b.*?<\/footer>/s.exec(html) ?? [];
  assert.deepEqual(named(footer), [
    'Gyblos',
    'Docs',
    'Paper',
    'llms.txt',
    'GitHub',
    'X',
  ]);
  const menus = [
    ...html.matchAll(/<nav aria-label="(?:Explorer|Pages)".*?<\/nav>/gs),
  ];
  const labels = PAGE_LINKS.map(({ label }) => label);
  assert.deepEqual(
    menus.map(([menu]) => named(menu)),
    [labels, labels],
  );
});

void test('the brand is drawn once, in its own color and size, and no footer link says its name twice', async () => {
  const { pages } = await explorer.render(sources('populated'), ['/']);
  const [html = ''] = pages;
  const [footer = ''] = /<footer\b.*?<\/footer>/s.exec(html) ?? [];
  assert.match(footer, /<svg\b[^>]*class="size-4 shrink-0 text-mark"/);
  assert.equal(html.match(/<path\b[^>]* d="M136\.15 /g)?.length, 1);
  assert.doesNotMatch(footer, /<a\b[^>]* title=/);
});

void test('no page separates text with a middle dot', async () => {
  const routes = [
    ...PAGE_LINKS.map(({ href }) => href),
    `/sellers/${NODE}`,
    modelHref(MODEL),
    modelHref({ ...MODEL, modelId: 'qwen3-0.6b' }),
    `/addresses/${ADDRESS}`,
    `/channels/${ADDRESS}`,
  ];
  const { pages } = await explorer.render(sources('populated'), routes);
  for (const [index, route] of routes.entries())
    assert.doesNotMatch(
      (pages[index] ?? '').replaceAll(/<script\b.*?<\/script>/gs, ''),
      /.{0,40}·.{0,20}/,
      route,
    );
});

void test('two figures that do not fit side by side go on two lines', async () => {
  const { pages } = await explorer.render(sources('populated'), ['/']);
  const [, box = ''] =
    /class="([^"]*)"><span data-sides=""/.exec(pages[0] ?? '') ?? [];
  assert.match(box, /\*:data-sides:flex-wrap/);
});

function chart(html: string, label: string) {
  const [, ...charts] = html.split('<div role="group" aria-label="');
  const found = charts.find((part) => part.startsWith(`${label},`));
  assert.ok(found, label);
  const [, row = ''] =
    /<div aria-hidden="true" class="mt-\[7px\][^"]*">(.*?)<\/div>/s.exec(
      found,
    ) ?? [];
  const place = (classes: string) => {
    if (classes.includes('-translate-x-1/2')) return 'left edge';
    return classes.includes('flex-1') ? 'under' : 'right edge';
  };
  return {
    room: /<span aria-hidden="true" class="invisible [^"]*">([^<]*)</.exec(
      found,
    )?.[1],
    ticks: [...row.matchAll(/<span class="([^"]*)">([^<]*)</g)].map(
      ([, classes = '', tick]) => [tick, place(classes)],
    ),
  };
}

void test('a first-token label stands at the edge of its bar, a date under it', async () => {
  const { pages } = await explorer.render(chartSources(MODEL.modelId), [
    modelHref(MODEL),
    '/stats?range=7',
  ]);
  const [model = '', stats = ''] = pages;
  assert.deepEqual(chart(model, 'Requests by time to first token').ticks, [
    ['0.1', 'left edge'],
    ['0.2', 'left edge'],
    ['0.5', 'left edge'],
    ['1 s', 'right edge'],
  ]);
  const paid = chart(stats, 'Paid to sellers');
  assert.ok(paid.ticks.length);
  assert.ok(paid.ticks.every(([, place]) => place === 'under'));
});

void test('a chart keeps beside its bars the room of its longest axis label', async () => {
  const { pages } = await explorer.render(chartSources(MODEL.modelId), [
    '/stats?range=7',
  ]);
  assert.equal(chart(pages[0] ?? '', 'Paid to sellers').room, '$0.0025');
});

void test('a chart title wraps instead of being cut', async () => {
  const { pages } = await explorer.render(sources('populated'), [
    modelHref(MODEL),
  ]);
  const title = /<span class="([^"]*)">Requests by time to first token</.exec(
    pages[0] ?? '',
  );
  assert.ok(title);
  assert.doesNotMatch(title[1] ?? '', /\btruncate\b/);
});

void test('a period without data is drawn as dots across its column, not as a dashed border, which Chrome fills when it is short', async () => {
  const { pages } = await explorer.render(chartSources(MODEL.modelId), [
    '/stats?range=7',
  ]);
  const html = pages[0] ?? '';
  assert.doesNotMatch(html, /\bborder-dashed\b/);
  const marks = [
    ...html.matchAll(/class="([^"]*repeating-linear-gradient[^"]*)"/g),
  ].map(([, classes = '']) => classes);
  assert.ok(marks.length, 'the page has a period without data');
  for (const mark of marks) assert.match(mark, /w-\[min\(18px,100%-2px\)\]/);
});

void test('the controls of a page title start at the left when they go under it', async () => {
  const { pages } = await explorer.render(sources('populated'), ['/sellers']);
  const [, note = '', controls = ''] =
    /<h1\b[^>]*>Sellers<\/h1><span class="([^"]*)">.*?<\/span><div class="([^"]*)">/s.exec(
      pages[0] ?? '',
    ) ?? [];
  assert.match(controls, /\bflex-wrap\b/);
  assert.doesNotMatch(controls, /\bml-auto\b/);
  assert.match(note, /\bgrow\b/);
});
