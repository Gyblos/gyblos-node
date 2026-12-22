import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import { getChannelTable } from '@gyblos/explorer/chain-channels';
import {
  chainChannelsUrl,
  channelRow,
  parseChainChannels,
} from '@gyblos/explorer/chain-channels-shape';
import { NETWORKS } from '@gyblos/explorer/config';
import { CHAIN_CHANNELS, PAGING } from '@gyblos/explorer/constants';
import { readQuery } from '@gyblos/explorer/paging';
import { parseChainChannelQuery } from '@gyblos/metrics-collector/stats-chain-channels';
import { CHAIN_CHANNEL_LIST } from '@gyblos/metrics-collector/stats-chain-channels-constants';

const PAYER = 'BcCTMCyWh1GHxKTfavFh5tTJ1pRNwtkdiRnXH78MDEb';
const OWNER = 'CQ3znZDWsSH6unNaov2aizowCueQPFozRUyRrMuyuJde';
const NODE = 'ab'.repeat(32);
const SIGNATURE = '5'.repeat(87);
const PATH = `/addresses/${PAYER}`;

const closed = {
  channel: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  payee: OWNER,
  recipients: [OWNER, '4Ui1dfvqbFx9CtjXNcKajHdr7aKT1nbYRiYjB1s7umNy'],
  openedAt: Date.UTC(2026, 11, 1, 10),
  state: 'closed',
  depositAtomic: '1000000',
  spentAtomic: '213',
  refundAtomic: '999787',
  closedAt: Date.UTC(2026, 11, 1, 11),
  closeKind: 'settle_and_seal',
  closeSignature: SIGNATURE,
};
const open = {
  ...closed,
  channel: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  recipients: ['9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin'],
  state: 'open',
  spentAtomic: '0',
  refundAtomic: null,
  closedAt: null,
  closeKind: null,
  closeSignature: null,
};
const answer = (channels: unknown[], total = channels.length, page = 1) => ({
  network: NETWORKS.devnet.caip2,
  programId: 'P',
  mint: NETWORKS.devnet.usdc,
  payer: PAYER,
  total,
  page,
  channels,
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
function serve(body: unknown, status = 200, ...later: unknown[]) {
  const urls: string[] = [];
  const bodies = [body, ...later];
  globalThis.fetch = (input: string | URL | Request) => {
    urls.push(String(input));
    const next = bodies[Math.min(urls.length, bodies.length) - 1];
    return Promise.resolve(new Response(JSON.stringify(next), { status }));
  };
  return urls;
}

void test('the explorer asks the collector for one payer with the canonical channel query', () => {
  assert.equal(CHAIN_CHANNELS.payerParam, CHAIN_CHANNEL_LIST.params.PAYER);
  assert.ok(CHAIN_CHANNELS.pageRows <= CHAIN_CHANNEL_LIST.maxLimit);
  assert.notEqual(CHAIN_CHANNELS.pageRows, CHAIN_CHANNEL_LIST.defaultLimit);
  assert.equal(
    chainChannelsUrl('https://c.test/v1', PAYER, 1),
    `https://c.test/v1/stats/chain/channels?payer=${PAYER}&limit=${CHAIN_CHANNELS.pageRows}`,
  );
  for (const page of [1, 3]) {
    const url = new URL(chainChannelsUrl('https://c.test/v1', PAYER, page));
    assert.equal(url.pathname, CHAIN_CHANNEL_LIST.route);
    assert.deepEqual(parseChainChannelQuery(url.searchParams), {
      payer: PAYER,
      limit: CHAIN_CHANNELS.pageRows,
      page,
    });
  }
});

void test('a channel answer is parsed strictly', () => {
  const parsed = parseChainChannels(answer([closed, open]));
  assert.equal(parsed.total, 2);
  assert.equal(parsed.channels[0]!.depositAtomic, 1_000_000n);
  assert.equal(parsed.channels[1]!.refundAtomic, null);
  for (const broken of [
    { ...closed, state: 'returned' },
    { ...closed, depositAtomic: '-1' },
    { ...closed, spentAtomic: 213 },
    { ...closed, closeKind: 'reclaim' },
    { ...closed, recipients: 'x' },
    { ...closed, openedAt: 'today' },
    { ...closed, channel: 'not-base58-0OIl' },
    { ...closed, channel: '1111111111111111111111111111111' },
    { ...closed, recipients: [OWNER, 'Treasury'] },
    { ...closed, closeSignature: OWNER },
    { ...closed, closeSignature: '0'.repeat(87) },
  ])
    assert.throws(() => parseChainChannels(answer([broken])));
  assert.throws(() => parseChainChannels({ ...answer([]), total: -1 }));
});

void test('a channel row names its listed seller, amounts in USDC and how it closed', () => {
  const owners = new Map([[OWNER, { nodeId: NODE, owner: OWNER }]]);
  const [settled, running] = parseChainChannels(
    answer([closed, open]),
  ).channels.map((channel) => channelRow(channel, owners, NETWORKS.devnet));
  assert.deepEqual(settled, {
    key: closed.channel,
    channel: closed.channel,
    payTo: OWNER,
    seller: { nodeId: NODE, owner: OWNER },
    state: 'closed',
    label: 'Closed',
    openedAt: closed.openedAt,
    closedAt: closed.closedAt,
    deposit: '$1.000000',
    spent: '$0.000213',
    refund: '$0.999787',
    close: {
      label: 'Settled',
      signature: '555555…555555',
      href: `https://explorer.solana.com/tx/${SIGNATURE}?cluster=devnet`,
    },
  });
  assert.deepEqual(
    [running!.seller, running!.label, running!.refund, running!.close],
    [null, 'Open', '—', null],
  );
  const withdrawn = channelRow(
    parseChainChannels(answer([{ ...closed, closeKind: 'seal' }])).channels[0]!,
    new Map(),
    NETWORKS.mainnet,
  );
  assert.deepEqual(withdrawn.close, {
    label: 'Withdrawn',
    signature: '555555…555555',
    href: `https://explorer.solana.com/tx/${SIGNATURE}`,
  });
  assert.equal(withdrawn.seller, null);
});

void test('the address page reads its channel page from the network collector and pages by number', async () => {
  const urls = serve(answer([closed], 11, 2));
  const query = readQuery(
    new URLSearchParams({ [PAGING.params.channels]: '2' }),
    PATH,
  );
  const table = await getChannelTable(query, PAYER, NETWORKS.devnet);
  assert.equal(table.error, null);
  assert.equal(
    urls[0],
    chainChannelsUrl(NETWORKS.devnet.collectorUrl, PAYER, 2),
  );
  assert.equal(table.channels.length, 1);
  assert.equal(table.pager.page, 2);
  assert.equal(table.pager.pages, 2);
  assert.equal(table.pager.hrefs[1], `${PATH}#${PAGING.anchors.channels}`);
  serve({ error: 'COLLECTOR_UNAVAILABLE' }, 503);
  const failed = await getChannelTable(query, PAYER, NETWORKS.devnet);
  assert.equal(typeof failed.error, 'string');
  assert.deepEqual(failed.channels, []);
  for (const wrong of [
    answer([closed], 1, 3),
    { ...answer([closed], 11, 2), payer: OWNER },
    answer([], 11, 2),
    answer([closed, open], 11, 2),
  ]) {
    serve(wrong);
    const mismatch = await getChannelTable(query, PAYER, NETWORKS.devnet);
    assert.equal(typeof mismatch.error, 'string');
  }
});

void test('a channel page past the end shows page 1, as the other numbered tables do', async () => {
  const urls = serve(answer([], 2, 5), 200, answer([closed, open], 2, 1));
  const query = readQuery(
    new URLSearchParams({ [PAGING.params.channels]: '5' }),
    PATH,
  );
  const table = await getChannelTable(query, PAYER, NETWORKS.devnet);
  assert.equal(table.error, null);
  assert.deepEqual(urls, [
    chainChannelsUrl(NETWORKS.devnet.collectorUrl, PAYER, 5),
    chainChannelsUrl(NETWORKS.devnet.collectorUrl, PAYER, 1),
  ]);
  assert.equal(table.channels.length, 2);
  assert.equal(table.pager.page, 1);
  assert.equal(table.pager.pages, 1);
  assert.equal(table.pager.rows, 'Rows 1–2 of 2');
});
