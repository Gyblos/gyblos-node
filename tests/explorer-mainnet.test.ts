import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { afterEach, mock } from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

import { COLLECTOR_URLS } from '@gyblos/config/collector';
import { DISCOVERY_INDEX_URLS } from '@gyblos/config/discovery';
import {
  DEVNET,
  DEVNET_USDC,
  MAINNET,
  MAINNET_USDC,
} from '@gyblos/config/network';
import { getTransactionTable } from '@gyblos/explorer/chain-txs';
import { getCompleteDays } from '@gyblos/explorer/collector';
import {
  explorerAddressUrl,
  explorerTxUrl,
  NETWORKS,
} from '@gyblos/explorer/config';
import {
  CHAIN_TXS,
  DISCOVERY,
  NETWORK,
  PAGES,
  PAGING,
  RANGE,
} from '@gyblos/explorer/constants';
import {
  loadSnapshot,
  refreshDiscovery,
  type DiscoveryKv,
} from '@gyblos/explorer/discovery-snapshot';
import {
  mainnetOpen,
  refreshedNetworks,
  requestedNetwork,
} from '@gyblos/explorer/network';
import { getSellersOnlineHistory } from '@gyblos/explorer/network-history';
import {
  networkSwitchHref,
  networkSwitchPath,
} from '@gyblos/explorer/network-switch';
import { getOfferPriceHistory } from '@gyblos/explorer/offer-price-history';
import { directoryHref, readQuery } from '@gyblos/explorer/paging';
import { rollingWindow, windowSlots } from '@gyblos/explorer/range';
import { scheduled } from '@gyblos/explorer/scheduled';
import { V2_PRICING } from '@gyblos/protocol/constants';

import { fakeIndex, fakeKv } from './support/explorer-discovery';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  mock.restoreAll();
});

function recordHosts() {
  const hosts: string[] = [];
  const answer = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    hosts.push(new URL(String(input)).host);
    return answer(input, init);
  }) as typeof fetch;
  return hosts;
}

const host = (url: string) => new URL(url).host;

void test('each network reads its own discovery index and collector, and devnet keeps its snapshot key', () => {
  assert.deepEqual(
    Object.values(NETWORKS).map((network) => [
      network.id,
      network.discoveryUrl,
      network.collectorUrl,
      network.caip2,
      network.usdc,
    ]),
    [
      [
        'devnet',
        DISCOVERY_INDEX_URLS.devnet,
        COLLECTOR_URLS.devnet,
        DEVNET,
        DEVNET_USDC,
      ],
      [
        'mainnet',
        DISCOVERY_INDEX_URLS.mainnet,
        COLLECTOR_URLS.mainnet,
        MAINNET,
        MAINNET_USDC,
      ],
    ],
  );
  assert.equal(NETWORKS.devnet.storedKey, DISCOVERY.storedKey);
  assert.notEqual(NETWORKS.mainnet.storedKey, NETWORKS.devnet.storedKey);
});

void test('mainnet is offered only when EXPLORER_MAINNET is on, and is then the default', () => {
  assert.equal(NETWORK.mainnetVariable, 'EXPLORER_MAINNET');
  for (const value of [undefined, '', 'off', 'true', '1', 'ON'])
    assert.equal(mainnetOpen(value), false, String(value));
  assert.equal(mainnetOpen('on'), true);
  for (const cookie of [undefined, 'devnet', 'mainnet'])
    assert.equal(requestedNetwork(cookie, false), NETWORKS.devnet);
  for (const cookie of [undefined, 'mainnet', 'testnet', 'DEVNET'])
    assert.equal(requestedNetwork(cookie, true), NETWORKS.mainnet);
  assert.equal(requestedNetwork('devnet', true), NETWORKS.devnet);
  assert.deepEqual(refreshedNetworks(false), [NETWORKS.devnet]);
  assert.deepEqual(refreshedNetworks(true), [
    NETWORKS.devnet,
    NETWORKS.mainnet,
  ]);
  const path = fileURLToPath(
    new URL('../apps/explorer/wrangler.jsonc', import.meta.url),
  );
  const { config } = ts.parseConfigFileTextToJson(
    path,
    readFileSync(path, 'utf8'),
  ) as { config: { vars: Record<string, string> } };
  assert.deepEqual(Object.keys(config.vars), [NETWORK.mainnetVariable]);
  assert.ok(
    [NETWORK.mainnetOn, 'off'].includes(config.vars[NETWORK.mainnetVariable]!),
  );
});

void test('Solana Explorer links name the devnet cluster only on devnet', () => {
  assert.equal(
    explorerTxUrl('sig', NETWORKS.devnet),
    'https://explorer.solana.com/tx/sig?cluster=devnet',
  );
  assert.equal(
    explorerTxUrl('sig', NETWORKS.mainnet),
    'https://explorer.solana.com/tx/sig',
  );
  assert.equal(
    explorerAddressUrl('addr', NETWORKS.devnet),
    'https://explorer.solana.com/address/addr?cluster=devnet',
  );
  assert.equal(
    explorerAddressUrl('addr', NETWORKS.mainnet),
    'https://explorer.solana.com/address/addr',
  );
});

void test('a mainnet discovery run reads the mainnet index into its own snapshot, apart from devnet', async () => {
  const { kv, stored } = fakeKv();
  fakeIndex({ models: { a: ['n1'] } });
  const hosts = recordHosts();
  await refreshDiscovery(kv, () => 1000, NETWORKS.mainnet);
  assert.deepEqual([...new Set(hosts)], [host(NETWORKS.mainnet.discoveryUrl)]);
  assert.deepEqual([...stored.keys()], [NETWORKS.mainnet.storedKey]);
  assert.equal(
    (await loadSnapshot(kv, 1000, NETWORKS.mainnet)).sellers.length,
    1,
  );
  assert.equal(
    (await loadSnapshot(kv, 1001, NETWORKS.devnet)).sellers.length,
    0,
  );
  assert.equal(
    (await loadSnapshot(kv, 1002, NETWORKS.mainnet)).sellers.length,
    1,
  );
});

void test('mainnet reads go to the mainnet collector and index, and keep only mainnet USDC prices', async () => {
  const now = Date.UTC(2026, 11, 10);
  mock.method(Date, 'now', () => now);
  const hosts: string[] = [];
  let answer: unknown = {};
  globalThis.fetch = ((input: string | URL | Request) => {
    hosts.push(new URL(String(input)).host);
    return Promise.resolve(Response.json(answer));
  }) as typeof fetch;

  await getCompleteDays(7, NETWORKS.mainnet);
  await getTransactionTable(readQuery({}), {}, NETWORKS.mainnet);
  await getSellersOnlineHistory(
    windowSlots(rollingWindow(7, now, 'UTC'), 'UTC', now),
    NETWORKS.mainnet,
  );
  assert.deepEqual(
    [...new Set(hosts)],
    [host(NETWORKS.mainnet.collectorUrl), host(NETWORKS.mainnet.discoveryUrl)],
  );

  const model = { modelId: 'lab/model', variant: null, quantization: null };
  const priced = (network: string, asset: string, contextTokens: number) => ({
    ...model,
    contextTokens,
    pricing: {
      network,
      asset,
      unit: V2_PRICING.unit,
      inputAtomicPerMtok: '1',
      outputAtomicPerMtok: '2',
    },
  });
  const day = 86_400_000;
  answer = {
    model: model.modelId,
    generatedAt: now,
    from: now - 92 * day,
    days: 92,
    truncated: false,
    periods: [
      {
        nodeId: 'a'.repeat(64),
        startedAt: now - day,
        expiresAt: now + day,
        endedAt: null,
        offers: [
          priced(MAINNET, MAINNET_USDC, 1024),
          priced(DEVNET, DEVNET_USDC, 2048),
          priced(MAINNET, DEVNET_USDC, 4096),
        ],
      },
    ],
  };
  hosts.length = 0;
  const history = await getOfferPriceHistory({ model }, NETWORKS.mainnet);
  assert.deepEqual(hosts, [host(NETWORKS.mainnet.discoveryUrl)]);
  assert.equal(history.error, false);
  assert.deepEqual(
    history.series.map((series) => series.contextTokens),
    [1024],
  );
});

void test('a network switch on a transaction, seller or model page goes to its list; other pages stay', () => {
  assert.equal(networkSwitchPath('/transactions/abc'), PAGES.transactions);
  assert.equal(networkSwitchPath('/channels/abc'), PAGES.transactions);
  assert.equal(networkSwitchPath('/sellers/node'), PAGES.sellers);
  assert.equal(networkSwitchPath('/models/model-slug'), PAGES.models);
  for (const path of [
    PAGES.network,
    PAGES.transactions,
    PAGES.sellers,
    PAGES.models,
    PAGES.stats,
    '/addresses/address',
  ])
    assert.equal(networkSwitchPath(path), null, path);
});

void test('a network switch from a model or seller page keeps the range its list link carries', () => {
  const models = new URLSearchParams({ [RANGE.param]: '30' });
  const modelList = networkSwitchHref('/models/model-slug', models);
  assert.equal(
    modelList,
    directoryHref(PAGES.models, readQuery(models, '/models/model-slug')),
  );
  assert.notEqual(modelList, PAGES.models);
  const sellers = new URLSearchParams({ [RANGE.param]: '7' });
  const sellerList = networkSwitchHref('/sellers/node', sellers);
  assert.equal(
    sellerList,
    directoryHref(PAGES.sellers, readQuery(sellers, '/sellers/node')),
  );
  assert.notEqual(sellerList, PAGES.sellers);
  assert.equal(
    networkSwitchHref('/transactions/abc', new URLSearchParams()),
    PAGES.transactions,
  );
  assert.equal(networkSwitchHref('/stats', models), null);
});

void test('a network switch drops the transaction cursor and table pages and keeps the range', () => {
  const href = (path: string, query: Record<string, string>) =>
    networkSwitchHref(path, new URLSearchParams(query));
  assert.equal(
    href(PAGES.transactions, {
      [CHAIN_TXS.param]: 'cursor',
      [PAGING.params.transactions]: '3',
    }),
    PAGES.transactions,
  );
  assert.equal(
    href(PAGES.network, {
      [RANGE.param]: '30',
      [CHAIN_TXS.param]: 'cursor',
      [PAGING.params.sellers]: '2',
    }),
    `${PAGES.network}?${RANGE.param}=30`,
  );
  assert.equal(href(PAGES.stats, { [RANGE.param]: '30' }), null);
  assert.equal(href('/addresses/address', {}), null);
});

void test('the scheduled run refreshes mainnet only after the devnet run settles', async () => {
  const errors = mock.method(console, 'error', () => undefined);
  const { kv } = fakeKv();
  fakeIndex({ models: { a: ['n1'] } });
  const answer = globalThis.fetch;
  const hosts: string[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = () => resolve();
  });
  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const requested = new URL(String(input)).host;
    hosts.push(requested);
    if (requested === host(NETWORKS.devnet.discoveryUrl)) await gate;
    return answer(input, init);
  }) as typeof fetch;
  const runs: Promise<unknown>[] = [];
  scheduled(
    null,
    { DISCOVERY: kv, [NETWORK.mainnetVariable]: NETWORK.mainnetOn },
    { waitUntil: (run) => runs.push(run) },
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual([...new Set(hosts)], [host(NETWORKS.devnet.discoveryUrl)]);
  release();
  await Promise.all(runs);
  assert.deepEqual(
    [...new Set(hosts)],
    [host(NETWORKS.devnet.discoveryUrl), host(NETWORKS.mainnet.discoveryUrl)],
  );

  const { kv: second, stored } = fakeKv();
  const devnetDown: DiscoveryKv = {
    get: (key) =>
      key === NETWORKS.devnet.storedKey
        ? Promise.reject(new Error('kv down'))
        : second.get(key),
    put: (key, value) => second.put(key, value),
  };
  hosts.length = 0;
  runs.length = 0;
  scheduled(
    null,
    { DISCOVERY: devnetDown, [NETWORK.mainnetVariable]: NETWORK.mainnetOn },
    { waitUntil: (run) => runs.push(run) },
  );
  await Promise.all(runs);
  assert.deepEqual([...new Set(hosts)], [host(NETWORKS.mainnet.discoveryUrl)]);
  assert.deepEqual([...stored.keys()], [NETWORKS.mainnet.storedKey]);
  assert.ok(
    errors.mock.calls.some(
      (call) =>
        call.arguments[0] === 'discovery run failed (devnet): nothing stored',
    ),
  );
});
