import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  desktopBuyerNetwork,
  prepareDesktopBuyer,
} from '@gyblos/buyer/desktop-startup';
import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { DISCOVERY_INDEX_URLS } from '@gyblos/config/discovery';
import {
  desktopNetworkPaths,
  desktopNetworkProfile,
} from '@gyblos/config/home-desktop';
import {
  DEVNET,
  DEVNET_USDC,
  MAINNET,
  MAINNET_USDC,
  SOLANA_NETWORKS,
} from '@gyblos/config/network';
import { readAnnouncements } from '@gyblos/desktop/network-catalog-reader';
import { createCatalogSession } from '@gyblos/desktop/network-catalog-session';
import {
  DESKTOP_NETWORK,
  desktopNetworkName,
} from '@gyblos/desktop/network-channels';
import { parseDesktopNetwork } from '@gyblos/desktop/network-model';
import {
  networkSelector,
  retireDesktopNetworkServices,
  type NetworkServiceRetirement,
} from '@gyblos/desktop/network-session';
import { desktopNetworkStore } from '@gyblos/desktop/network-store';
import { usdcApiAmount } from '@gyblos/desktop/usdc-api-model';
import { X402Client } from '@gyblos/desktop/x402-client';
import { buyerEnvironment } from '@gyblos/desktop/x402-managed';
import {
  x402Amount,
  x402Explorer,
  x402Policy,
  x402PolicyExplorer,
  x402StatAmount,
} from '@gyblos/desktop/x402-model';
import { BUYER_API, BUYER_SIDECAR } from '@gyblos/protocol/buyer-api';
import { signPublicV2 } from '@gyblos/protocol/public-v2';

import { readBuyerConfig } from './support/buyer-config';
import { home, role } from './support/buyer-init';
import { devnetClient, devnetEnvironment } from './support/desktop-network';
import { budget, policy, token } from './support/desktop-paid-chat';
import {
  DISCOVERY_NOW,
  discoverySeller,
  jsonResponse,
  sellersBody,
} from './support/discovery-fixture';

const payer = '11111111111111111111111111111111';
const signature =
  '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW';

function mainnetPolicy() {
  return {
    version: BUYER_API.VERSION,
    policyId: '00000000-0000-4000-8000-000000000002',
    network: MAINNET,
    payer,
    mint: MAINNET_USDC,
    model: 'qwen',
    maxTokens: 256,
    maxAtomic: '0',
  };
}

void test('the devnet profile stays where it is and mainnet gets its own buyer profile', () => {
  assert.equal(
    desktopNetworkProfile('/profile', SOLANA_NETWORKS.DEVNET),
    '/profile',
  );
  assert.equal(
    desktopNetworkProfile('/profile', SOLANA_NETWORKS.MAINNET),
    join('/profile', 'mainnet'),
  );
  assert.equal(
    desktopNetworkPaths('/profile').state,
    join('/profile', 'desktop-network-v1.json'),
  );
});

void test('the selected network persists privately and anything unreadable falls back to devnet', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'desktop-network-'));
  const store = desktopNetworkStore(profile);
  assert.equal(await store.read(), SOLANA_NETWORKS.DEVNET);
  await store.write(SOLANA_NETWORKS.MAINNET);
  assert.equal(await store.read(), SOLANA_NETWORKS.MAINNET);
  await writeFile(desktopNetworkPaths(profile).state, '{"network":"testnet"}');
  assert.equal(await store.read(), SOLANA_NETWORKS.DEVNET);
  assert.equal(desktopNetworkName('mainnet'), SOLANA_NETWORKS.MAINNET);
  assert.equal(desktopNetworkName(MAINNET), null);
  assert.equal(
    parseDesktopNetwork({ network: 'devnet' }),
    SOLANA_NETWORKS.DEVNET,
  );
  assert.equal(parseDesktopNetwork({ network: 'x' }), null);
  assert.notEqual(
    DESKTOP_NETWORK.CURRENT_CHANNEL,
    DESKTOP_NETWORK.SELECT_CHANNEL,
  );
});

void test('selecting a network refuses while a paid request is active and swaps the buyer services when idle', async () => {
  const calls: string[] = [];
  let idle = false;
  let openFails = false;
  const selector = networkSelector({
    initial: SOLANA_NETWORKS.DEVNET,
    retire: async () => {
      calls.push('retire');
      return idle;
    },
    persist: async (network) => {
      calls.push('persist:' + network);
    },
    open: async (network) => {
      calls.push('open:' + network);
      if (openFails) throw new Error('synthetic');
    },
    relaunch: () => {
      calls.push('relaunch');
    },
    failed: (phase) => {
      calls.push('failed:' + phase);
    },
  });
  assert.equal(await selector.select('mainnet'), false);
  assert.equal(selector.current(), SOLANA_NETWORKS.DEVNET);
  assert.deepEqual(calls, ['retire']);
  assert.equal(await selector.select('testnet'), false);
  assert.equal(await selector.select('devnet'), true);
  idle = true;
  calls.length = 0;
  assert.equal(await selector.select('mainnet'), true);
  assert.equal(selector.current(), SOLANA_NETWORKS.MAINNET);
  assert.deepEqual(calls, ['retire', 'persist:mainnet', 'open:mainnet']);
  openFails = true;
  calls.length = 0;
  assert.equal(await selector.select('devnet'), true);
  assert.deepEqual(calls, [
    'retire',
    'persist:devnet',
    'open:devnet',
    'failed:open',
    'relaunch',
  ]);
});

void test('network service retirement keeps Portal open when the buyer refuses to retire', async () => {
  const events: string[] = [];
  const services: NetworkServiceRetirement = {
    x402: {
      retire: async () => {
        events.push('x402-retire');
        return false;
      },
      close: async () => {
        events.push('x402-close');
      },
    },
    portal: {
      close: async () => {
        events.push('portal-close');
      },
    },
    recovery: () => {
      events.push('recovery-close');
    },
    promo: () => {
      events.push('promo-close');
    },
  };
  assert.equal(await retireDesktopNetworkServices(services), false);
  assert.deepEqual(events, ['x402-retire']);
  assert.ok(services.x402);
  assert.ok(services.portal);
});

void test('network service retirement closes Portal only after the buyer retires', async () => {
  const events: string[] = [];
  const services: NetworkServiceRetirement = {
    x402: {
      retire: async () => {
        events.push('x402-retire');
        return true;
      },
      close: async () => {
        events.push('x402-close');
      },
    },
    portal: {
      close: async () => {
        events.push('portal-close');
      },
    },
    recovery: () => {
      events.push('recovery-close');
    },
    promo: () => {
      events.push('promo-close');
    },
  };
  assert.equal(await retireDesktopNetworkServices(services), true);
  assert.deepEqual(events, [
    'x402-retire',
    'portal-close',
    'recovery-close',
    'promo-close',
    'x402-close',
  ]);
  assert.equal(services.x402, null);
  assert.equal(services.portal, null);
});

void test('a failed save keeps the current network and reopens its services', async () => {
  const calls: string[] = [];
  const selector = networkSelector({
    initial: SOLANA_NETWORKS.DEVNET,
    retire: async () => true,
    persist: async () => {
      throw new Error('synthetic');
    },
    open: async (network) => {
      calls.push('open:' + network);
    },
    relaunch: () => {
      calls.push('relaunch');
    },
    failed: (phase) => {
      calls.push('failed:' + phase);
    },
  });
  assert.equal(await selector.select('mainnet'), false);
  assert.equal(selector.current(), SOLANA_NETWORKS.DEVNET);
  assert.deepEqual(calls, ['failed:save', 'open:devnet']);
});

void test('the buyer utility learns its network from the desktop and mints that network’s USDC', async () => {
  const environment = buyerEnvironment(
    '/synthetic-home',
    undefined,
    {},
    undefined,
    SOLANA_NETWORKS.MAINNET,
  );
  assert.equal(environment[BUYER_SIDECAR.NETWORK_ENVIRONMENT], 'mainnet');
  assert.equal(
    devnetEnvironment('/synthetic-home', undefined, {})[
      BUYER_SIDECAR.NETWORK_ENVIRONMENT
    ],
    'devnet',
  );
  assert.equal(desktopBuyerNetwork(environment), SOLANA_NETWORKS.MAINNET);
  assert.throws(() => desktopBuyerNetwork({}));
  assert.throws(() =>
    desktopBuyerNetwork({ [BUYER_SIDECAR.NETWORK_ENVIRONMENT]: 'testnet' }),
  );
  const f = await home();
  await prepareDesktopBuyer({
    environment: f.environment,
    network: SOLANA_NETWORKS.MAINNET,
    prepareRole: async () => ({ ...role(), mint: MAINNET_USDC }),
  });
  const written = parseBuyerSelectionConfig(await readBuyerConfig(f.path));
  assert.equal(
    written.discovery?.baseUrl,
    DISCOVERY_INDEX_URLS[SOLANA_NETWORKS.MAINNET],
  );
  assert.equal(written.request.network, MAINNET);
  assert.equal(written.request.asset, MAINNET_USDC);
});

async function mainnetListing(input = '52000', output = '208000') {
  const source = await discoverySeller({ modelId: 'qwen3:0.6b' });
  const catalog = {
    ...source.catalog,
    models: source.catalog.models.map((model) => ({
      ...model,
      pricing: {
        ...model.pricing,
        network: MAINNET,
        asset: MAINNET_USDC,
        inputAtomicPerMtok: input,
        outputAtomicPerMtok: output,
      },
    })),
  };
  return {
    catalog: await signPublicV2(catalog, source.signer),
    presence: await source.presenceFor(catalog),
  };
}

void test('the mainnet catalog reads the mainnet index and shows only mainnet USDC listings', async () => {
  const signed = await mainnetListing();
  const urls: string[] = [];
  const read = (
    network: (typeof SOLANA_NETWORKS)[keyof typeof SOLANA_NETWORKS],
  ) =>
    readAnnouncements(
      async (url) => {
        urls.push(url);
        return jsonResponse(200, sellersBody([signed]));
      },
      'qwen3:0.6b',
      () => DISCOVERY_NOW,
      new AbortController().signal,
      network,
      undefined,
      false,
      undefined,
    );
  assert.equal((await read(SOLANA_NETWORKS.MAINNET)).models.length, 1);
  assert.ok(
    urls[0]?.startsWith(
      DISCOVERY_INDEX_URLS[SOLANA_NETWORKS.MAINNET] + '/sellers?',
    ),
  );
  assert.equal((await read(SOLANA_NETWORKS.DEVNET)).models.length, 0);
  assert.ok(
    urls[1]?.startsWith(DISCOVERY_INDEX_URLS[SOLANA_NETWORKS.DEVNET] + '/'),
  );
});

void test('mainnet USDC policies are accepted and shown in USDC, other mainnet mints are not', () => {
  assert.equal(x402Policy(mainnetPolicy()).network, MAINNET);
  assert.throws(() => x402Policy({ ...mainnetPolicy(), mint: DEVNET_USDC }));
  assert.equal(x402Amount('1500000', { mint: MAINNET_USDC }), '1.500000');
  assert.equal(x402StatAmount('1500000', { mint: MAINNET_USDC }), '1.5 USDC');
  assert.equal(
    usdcApiAmount('1500000', { network: MAINNET, mint: MAINNET_USDC, payer }),
    '1.5 USDC',
  );
  assert.equal(
    x402Explorer(signature, SOLANA_NETWORKS.MAINNET),
    'https://explorer.solana.com/tx/' + signature,
  );
  assert.equal(
    x402Explorer(signature, SOLANA_NETWORKS.DEVNET),
    'https://explorer.solana.com/tx/' + signature + '?cluster=devnet',
  );
  assert.equal(
    x402PolicyExplorer(signature, { network: MAINNET }),
    'https://explorer.solana.com/tx/' + signature,
  );
});

void test('only the current main frame may read or change the network', async () => {
  const { networkHandlers } = await import('@gyblos/desktop/network-session');
  let accepted = true;
  const selected: unknown[] = [];
  const handlers = networkHandlers(
    {
      current: () => SOLANA_NETWORKS.DEVNET,
      select: async (network: unknown) => {
        selected.push(network);
        return true;
      },
    },
    () => accepted,
  );
  const event = { sender: {}, senderFrame: {} };
  assert.deepEqual(handlers.current(event, []), {
    network: SOLANA_NETWORKS.DEVNET,
  });
  assert.equal(handlers.current(event, ['x']), null);
  assert.equal(await handlers.select(event, ['mainnet']), true);
  assert.equal(await handlers.select(event, []), false);
  accepted = false;
  assert.equal(handlers.current(event, []), null);
  assert.equal(await handlers.select(event, ['mainnet']), false);
  assert.deepEqual(selected, ['mainnet']);
});

void test('the app connects only a buyer on its selected network and keeps the current connection otherwise', async () => {
  const endpoint = 'http://127.0.0.1:8090/v1/chat/completions';
  let served: unknown = mainnetPolicy();
  const request = async () => Response.json(served);
  const devnet = devnetClient(budget(), request);
  await assert.rejects(devnet.connect(endpoint, token));
  assert.equal(devnet.policy(), null);
  served = policy;
  await devnet.connect(endpoint, token);
  served = mainnetPolicy();
  await assert.rejects(devnet.connect(endpoint, token));
  assert.equal(devnet.policy()?.network, DEVNET);
  const mainnet = new X402Client(budget(), request, SOLANA_NETWORKS.MAINNET);
  await mainnet.connect(endpoint, token);
  assert.equal(mainnet.policy()?.network, MAINNET);
  served = policy;
  await assert.rejects(mainnet.connect(endpoint, token));
  assert.equal(mainnet.policy()?.network, MAINNET);
});

void test('the catalog names every seller it verified, free or paid, and nothing while it is incomplete', async () => {
  const signed = await mainnetListing();
  const free = await mainnetListing('0', '0');
  const session = (failing: boolean) =>
    createCatalogSession(
      async (url) => {
        if (failing) return jsonResponse(503, {});
        return new URL(url).pathname.endsWith('/models')
          ? jsonResponse(200, {
              models: [{ id: 'qwen3:0.6b', sellers: 1 }],
              generatedAt: DISCOVERY_NOW,
            })
          : jsonResponse(200, sellersBody([signed, free]));
      },
      () => DISCOVERY_NOW,
      new AbortController().signal,
      undefined,
      SOLANA_NETWORKS.MAINNET,
    );
  assert.deepEqual(
    [...((await session(false).sellers()) ?? [])].sort(),
    [signed.catalog.record.nodeId, free.catalog.record.nodeId].sort(),
  );
  assert.equal(await session(true).sellers(), null);
});
