// Desktop network selection and mainnet funding plumbing over synthetic homes, RPC and announcements.
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  desktopBuyerNetwork,
  prepareDesktopBuyer,
} from '@gyblos/buyer/desktop-startup';
import { DISCOVERY_INDEX_URLS } from '@gyblos/config/discovery';
import {
  desktopNetworkPaths,
  desktopNetworkProfile,
} from '@gyblos/config/home-desktop';
import {
  DEVNET,
  DEVNET_USDC,
  MAINNET,
  MAINNET_GENESIS,
  MAINNET_USDC,
  SOLANA_NETWORKS,
} from '@gyblos/config/network';
import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';
import { fundingHandlers } from '@gyblos/desktop/funding-handlers';
import { parseBuyerFunding } from '@gyblos/desktop/funding-model';
import {
  DESKTOP_NETWORK,
  parseDesktopNetwork,
  parseNetworkSelection,
} from '@gyblos/desktop/network-model';
import { networkSelector } from '@gyblos/desktop/network-session';
import { desktopNetworkStore } from '@gyblos/desktop/network-store';
import { readAnnouncements } from '@gyblos/desktop/network-catalog-reader';
import { usdcApiAmount } from '@gyblos/desktop/usdc-api-model';
import { buyerEnvironment } from '@gyblos/desktop/x402-managed';
import {
  x402Amount,
  x402Explorer,
  x402Policy,
  x402StatAmount,
} from '@gyblos/desktop/x402-model';
import { localFundingRole } from '@gyblos/node/buyer-funding';
import {
  buyerSolBalance,
  buyerUsdcBalance,
} from '@gyblos/payments-upto/buyer-funding';
import { BUYER_API, BUYER_SIDECAR } from '@gyblos/protocol/buyer-api';
import { signPublicV2 } from '@gyblos/protocol/public-v2';

import { setupBuyer } from './support/buyer-home';
import { home, role } from './support/buyer-init';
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
    policyId: 'mainnet',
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
  assert.equal(parseDesktopNetwork('mainnet'), SOLANA_NETWORKS.MAINNET);
  assert.equal(parseDesktopNetwork(MAINNET), null);
  assert.deepEqual(parseNetworkSelection({ network: 'devnet' }), {
    network: SOLANA_NETWORKS.DEVNET,
  });
  assert.equal(parseNetworkSelection({ network: 'x' }), null);
  assert.notEqual(DESKTOP_NETWORK.CURRENT_CHANNEL, DESKTOP_NETWORK.SELECT_CHANNEL);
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
    'relaunch',
  ]);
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
  });
  assert.equal(await selector.select('mainnet'), false);
  assert.equal(selector.current(), SOLANA_NETWORKS.DEVNET);
  assert.deepEqual(calls, ['open:devnet']);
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
    buyerEnvironment('/synthetic-home', undefined, {})[
      BUYER_SIDECAR.NETWORK_ENVIRONMENT
    ],
    'devnet',
  );
  assert.equal(desktopBuyerNetwork(environment), SOLANA_NETWORKS.MAINNET);
  assert.equal(desktopBuyerNetwork({}), SOLANA_NETWORKS.DEVNET);
  assert.throws(() =>
    desktopBuyerNetwork({ [BUYER_SIDECAR.NETWORK_ENVIRONMENT]: 'testnet' }),
  );
  const f = await home();
  await prepareDesktopBuyer({
    environment: f.environment,
    network: SOLANA_NETWORKS.MAINNET,
    prepareRole: async () => ({ ...role(), mint: MAINNET_USDC }),
  });
});

async function mainnetListing() {
  const source = await discoverySeller();
  const catalog = {
    ...source.catalog,
    models: source.catalog.models.map((model) => ({
      ...model,
      pricing: {
        ...model.pricing,
        network: MAINNET,
        asset: MAINNET_USDC,
        inputAtomicPerMtok: '52000',
        outputAtomicPerMtok: '208000',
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
  const read = (network: (typeof SOLANA_NETWORKS)[keyof typeof SOLANA_NETWORKS]) =>
    readAnnouncements(
      async (url) => {
        urls.push(url);
        return jsonResponse(200, sellersBody([signed]));
      },
      'qwen3:0.6b',
      () => DISCOVERY_NOW,
      new AbortController().signal,
      undefined,
      false,
      undefined,
      network,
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
    usdcApiAmount('1500000', { ...mainnetPolicy(), limitAtomic: '0' }),
    '1.5 USDC',
  );
  assert.equal(
    x402Explorer(signature, MAINNET),
    'https://explorer.solana.com/tx/' + signature,
  );
  assert.equal(
    x402Explorer(signature),
    'https://explorer.solana.com/tx/' + signature + '?cluster=devnet',
  );
});

function rpc(genesis: string, accounts: Record<string, unknown>) {
  return async (_url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body)) as {
      id: string;
      method: string;
      params: unknown[];
    };
    const result =
      request.method === 'getGenesisHash'
        ? genesis
        : {
            context: { slot: 12 },
            value: accounts[String(request.params[0])] ?? null,
          };
    return Response.json({ jsonrpc: '2.0', id: request.id, result });
  };
}

void test('mainnet balances are read only from a mainnet RPC', async () => {
  const usdc = {
    owner: TOKEN_PROGRAM_ADDRESS,
    executable: false,
    lamports: 2039280,
    data: {
      program: 'spl-token',
      parsed: {
        type: 'account',
        info: {
          owner: payer,
          mint: MAINNET_USDC,
          state: 'initialized',
          tokenAmount: { amount: '600000', decimals: 6 },
        },
      },
    },
  };
  const wallet = {
    owner: payer,
    executable: false,
    lamports: 5000000,
    data: ['', 'base64'],
  };
  const { uptoTokenAccount } = await import('x402-upto-metered');
  const account = await uptoTokenAccount(
    payer,
    MAINNET_USDC,
    TOKEN_PROGRAM_ADDRESS,
  );
  const mainnet = rpc(MAINNET_GENESIS, { [account]: usdc, [payer]: wallet });
  assert.equal(
    await buyerUsdcBalance(payer, 'https://rpc.invalid', mainnet, MAINNET_USDC),
    '600000',
  );
  assert.equal(
    await buyerUsdcBalance(payer, 'https://rpc.invalid', mainnet),
    null,
  );
  assert.equal(
    await buyerSolBalance(payer, 'https://rpc.invalid', MAINNET_USDC, mainnet),
    '5000000',
  );
  assert.equal(
    await buyerSolBalance(
      payer,
      'https://rpc.invalid',
      MAINNET_USDC,
      rpc(MAINNET_GENESIS, {}),
    ),
    '0',
  );
  assert.equal(
    await buyerSolBalance(payer, 'https://rpc.invalid', DEVNET_USDC, mainnet),
    null,
  );
});

void test('mainnet funding has no faucet and reports the SOL balance for fees', async () => {
  const actions: string[] = [];
  const event = { sender: {}, senderFrame: {} };
  const service = fundingHandlers({
    accepts: () => true,
    fundable: async () => true,
    policy: mainnetPolicy,
    rpcUrl: async () => 'https://rpc.invalid',
    balance: async (_payer, _url, mint) => (mint === MAINNET_USDC ? '7' : null),
    lamports: async () => '5000',
    resolveOffer: async () => undefined,
    remaining: async () => ({ blocker: null, channelRemainingAtomic: null }),
    copy: (text) => {
      actions.push(text);
    },
    open: async (url) => {
      actions.push(url);
    },
  });
  const funding = await service.balance(event, []);
  assert.equal(funding?.network, MAINNET);
  assert.equal(funding?.balanceAtomic, '7');
  assert.equal(funding?.faucetAvailable, false);
  assert.equal(funding?.solLamports, '5000');
  assert.deepEqual(parseBuyerFunding(funding), funding);
  assert.equal(await service.faucet(event, [payer]), false);
  assert.equal(await service.copy(event, [payer]), true);
  assert.deepEqual(actions, [payer]);
  assert.equal(
    parseBuyerFunding({ ...funding, faucetAvailable: true }),
    null,
  );
  assert.equal(parseBuyerFunding({ ...funding, network: DEVNET }), null);
});

void test('the local mainnet buyer role backs mainnet funding observations', async () => {
  const f = await home();
  const buyer = await setupBuyer(f.environment.GYBLOS_HOME, MAINNET_USDC);
  const found = await localFundingRole(f.environment, {
    ...mainnetPolicy(),
    payer: buyer,
  });
  assert.equal(found?.mint, MAINNET_USDC);
  assert.equal(
    await localFundingRole(f.environment, {
      ...mainnetPolicy(),
      payer: buyer,
      network: DEVNET,
    }),
    null,
  );
});
