import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { UPTO_PROGRAM } from 'x402-upto-metered';

import { SOLANA_CHAINS } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { runAggregation } from '@gyblos/metrics-collector/aggregate';
import {
  COLLECTOR_ADMIN_TOKEN_BINDING,
  COLLECTOR_CHAINS,
  COLLECTOR_DB_BINDING,
  COLLECTOR_ERRORS,
  COLLECTOR_LIMITERS,
  COLLECTOR_NETWORK_BINDING,
  COLLECTOR_ROUTES,
} from '@gyblos/metrics-collector/constants';
import { rpcProbe } from '@gyblos/metrics-collector/rpc-probe';
import {
  createWorker,
  scheduledAggregation,
  scheduledChainIndex,
} from '@gyblos/metrics-collector/worker';

import { COLLECTOR_CLIENT_IP, fakeLimiter } from './support/metrics-collector';
import {
  chainRows,
  channel,
  DAY_MS,
  DAY1,
  delta,
  instruction,
  tx,
} from './support/metrics-collector-chain-rows';
import { createCollectorD1 } from './support/metrics-collector-d1';

const MAINNET = COLLECTOR_CHAINS[SOLANA_NETWORKS.MAINNET];
const DEVNET = COLLECTOR_CHAINS[SOLANA_NETWORKS.DEVNET];
const ORIGIN = 'https://collector-mainnet.test';
const TOKEN = 'a'.repeat(40);

const limiters = () =>
  Object.fromEntries(
    Object.values(COLLECTOR_LIMITERS).map((name) => [name, fakeLimiter()]),
  );

function payouts(database: ReturnType<typeof createCollectorD1>) {
  channel(database, 'C', {
    payer: 'payer',
    payee: 'seller',
    mint: MAINNET.usdc,
    gyblos: 1,
  });
  channel(database, 'D', {
    payer: 'payer',
    payee: 'seller',
    mint: DEVNET.usdc,
    gyblos: 1,
  });
  tx(database, 'open', DAY1, 1);
  instruction(database, 'open', 0, 'open', 'C', { amount: '1000' });
  instruction(database, 'open', 1, 'open', 'D', { amount: '700' });
  tx(database, 'top', DAY1 + 10, 1);
  instruction(database, 'top', 0, 'top_up', 'C', { amount: '500' });
  tx(database, 'pay', DAY1 + 20, 1);
  instruction(database, 'pay', 0, 'distribute', 'C');
  delta(database, 'pay', 'C', '-1500', MAINNET.usdc);
  delta(database, 'pay', 'seller', '960', MAINNET.usdc);
  delta(database, 'pay', MAINNET.feeTreasury, '40', MAINNET.usdc);
  delta(database, 'pay', MAINNET.programTreasury, '1', MAINNET.usdc);
  delta(database, 'pay', 'payer', '499', MAINNET.usdc);
}

void test('a mainnet collector counts mainnet USDC and the mainnet program treasury, never devnet USDC', async () => {
  const database = createCollectorD1();
  payouts(database);
  await runAggregation(database, DAY1 + DAY_MS, MAINNET);
  const [row] = chainRows(database, 'gyblos');
  assert.deepEqual(
    [
      row!.deposited_atomic,
      row!.paid_out_atomic,
      row!.gyblos_fees_atomic,
      row!.program_treasury_atomic,
      row!.refunded_atomic,
    ],
    ['1500', '960', '40', '1', '499'],
  );

  const devnet = createCollectorD1();
  payouts(devnet);
  await runAggregation(devnet, DAY1 + DAY_MS, DEVNET);
  const [devnetRow] = chainRows(devnet, 'gyblos');
  assert.deepEqual(
    [devnetRow!.deposited_atomic, devnetRow!.paid_out_atomic],
    ['700', '0'],
  );
});

void test('the worker answers chain stats for its configured network, devnet by default', async () => {
  const read = async (network: string | undefined, path: string) => {
    const database = createCollectorD1();
    const bindings = {
      [COLLECTOR_DB_BINDING]: database,
      ...limiters(),
      ...(network === undefined
        ? {}
        : { [COLLECTOR_NETWORK_BINDING]: network }),
    };
    const response = await createWorker().fetch(
      new Request(`${ORIGIN}${path}`, {
        headers: { 'cf-connecting-ip': COLLECTOR_CLIENT_IP },
      }),
      bindings,
    );
    return {
      status: response.status,
      body: (await response.json()) as Record<string, unknown>,
    };
  };
  const chain = '/v1/stats/chain?from=2026-11-10&to=2026-11-10';
  const txs = '/v1/stats/chain/txs';

  const mainnet = await read('mainnet', chain);
  assert.equal(mainnet.status, 200);
  assert.deepEqual(
    [mainnet.body.network, mainnet.body.mint, mainnet.body.programId],
    [MAINNET.caip2, MAINNET.usdc, MAINNET.channelProgram],
  );
  const mainnetTxs = await read('mainnet', txs);
  assert.deepEqual(
    [mainnetTxs.body.network, mainnetTxs.body.mint, mainnetTxs.body.treasury],
    [MAINNET.caip2, MAINNET.usdc, MAINNET.feeTreasury],
  );

  const devnet = await read(undefined, chain);
  assert.deepEqual(
    [devnet.body.network, devnet.body.mint],
    [DEVNET.caip2, DEVNET.usdc],
  );
  const devnetTxs = await read('devnet', txs);
  assert.deepEqual(
    [devnetTxs.body.network, devnetTxs.body.mint],
    [DEVNET.caip2, DEVNET.usdc],
  );

  for (const unknown of ['testnet', '', 'MAINNET']) {
    const refused = await read(unknown, chain);
    assert.equal(refused.status, 503, unknown);
    assert.equal(refused.body.error, COLLECTOR_ERRORS.UNAVAILABLE);
  }
});

void test('a mainnet chain index reads mainnet endpoints only and an unknown network reads nothing', async () => {
  const hosts: string[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    hosts.push(url.hostname);
    if (url.hostname === new URL(MAINNET.rpcUrl).hostname)
      return new Response('forbidden', { status: 403 });
    const body = JSON.parse(String(init?.body)) as {
      id: number;
      method: string;
    };
    return Response.json({
      jsonrpc: '2.0',
      id: body.id,
      result: body.method === 'getGenesisHash' ? MAINNET.genesis : [],
    });
  }) as typeof fetch;
  const result = await scheduledChainIndex(
    {
      [COLLECTOR_DB_BINDING]: createCollectorD1(),
      [COLLECTOR_NETWORK_BINDING]: 'mainnet',
      COLLECTOR_SOLANA_RPC_URL: 'https://mainnet.helius-rpc.com/?api-key=k',
    },
    1000,
    fetcher,
    () => Promise.resolve(),
  );
  assert.ok(result);
  assert.equal(result.usage.primary.rateLimited, 1);
  assert.equal(result.usage.fallback.wrongNetwork, 0);
  assert.deepEqual(
    [...new Set(hosts)],
    [new URL(MAINNET.rpcUrl).hostname, 'mainnet.helius-rpc.com'],
  );

  hosts.length = 0;
  const bindings = {
    [COLLECTOR_DB_BINDING]: createCollectorD1(),
    [COLLECTOR_NETWORK_BINDING]: 'testnet',
  };
  assert.equal(
    await scheduledChainIndex(bindings, 1000, fetcher, () => Promise.resolve()),
    undefined,
  );
  assert.equal(await scheduledAggregation(bindings, 1000), undefined);
  assert.deepEqual(hosts, []);
});

void test('scheduled chain index runs sharing a verified set ask each keyed endpoint its genesis hash once', async () => {
  const genesisAsks: string[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === new URL(MAINNET.rpcUrl).hostname)
      return new Response('forbidden', { status: 403 });
    const body = JSON.parse(String(init?.body)) as {
      id: number;
      method: string;
    };
    if (body.method === 'getGenesisHash') genesisAsks.push(url.hostname);
    return Response.json({
      jsonrpc: '2.0',
      id: body.id,
      result: body.method === 'getGenesisHash' ? MAINNET.genesis : [],
    });
  }) as typeof fetch;
  const bindings = {
    [COLLECTOR_DB_BINDING]: createCollectorD1(),
    [COLLECTOR_NETWORK_BINDING]: 'mainnet',
    COLLECTOR_SOLANA_RPC_URL: 'https://mainnet.helius-rpc.com/?api-key=k',
  };
  const verified = new Set<string>();
  for (const now of [1000, 2_000_000]) {
    const result = await scheduledChainIndex(
      bindings,
      now,
      fetcher,
      () => Promise.resolve(),
      verified,
    );
    assert.ok(result);
  }
  assert.deepEqual(genesisAsks, ['mainnet.helius-rpc.com']);

  const wrong = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { id: number };
    return Response.json({ jsonrpc: '2.0', id: body.id, result: 'other' });
  }) as typeof fetch;
  const refused = new Set<string>();
  const refusedRun = await scheduledChainIndex(
    { ...bindings, [COLLECTOR_DB_BINDING]: createCollectorD1() },
    3_000_000,
    wrong,
    () => Promise.resolve(),
    refused,
  );
  assert.equal(refusedRun, undefined);
  assert.equal(refused.size, 0);
});

void test('the RPC probe of a mainnet collector checks the public mainnet endpoint', async () => {
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== MAINNET.rpcUrl)
      return new Response('forbidden', { status: 403 });
    const body = JSON.parse(String(init?.body)) as {
      id: number;
      method: string;
    };
    return Response.json({
      jsonrpc: '2.0',
      id: body.id,
      result: body.method === 'getGenesisHash' ? MAINNET.genesis : [],
    });
  }) as typeof fetch;
  const response = await rpcProbe(
    new Request(`${ORIGIN}${COLLECTOR_ROUTES.RPC_PROBE}`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    }),
    {
      [COLLECTOR_ADMIN_TOKEN_BINDING]: TOKEN,
      [COLLECTOR_NETWORK_BINDING]: 'mainnet',
    },
    fetcher,
  );
  const body = (await response!.json()) as {
    results: { endpoint: string; ok: boolean }[];
  };
  assert.deepEqual(body.results[0], {
    ...body.results[0],
    endpoint: 'public',
    ok: true,
  });
});

void test('the mainnet deployment is its own Worker, database, limiters and host, and devnet stays the default', () => {
  const path = fileURLToPath(
    new URL('../apps/metrics-collector/wrangler.jsonc', import.meta.url),
  );
  const { config } = ts.parseConfigFileTextToJson(
    path,
    readFileSync(path, 'utf8'),
  ) as {
    config: {
      name: string;
      vars?: unknown;
      triggers: unknown;
      ratelimits: { name: string; namespace_id: string; simple: unknown }[];
      env: Record<
        string,
        {
          name: string;
          vars: Record<string, string>;
          triggers: unknown;
          d1_databases: Record<string, string>[];
          ratelimits: { name: string; namespace_id: string; simple: unknown }[];
          routes: unknown;
        }
      >;
    };
  };
  assert.equal(config.vars, undefined);
  const mainnet = config.env.mainnet!;
  assert.equal(mainnet.name, 'gyblos-collector-mainnet');
  assert.deepEqual(mainnet.vars, { [COLLECTOR_NETWORK_BINDING]: 'mainnet' });
  assert.deepEqual(mainnet.d1_databases, [
    {
      binding: COLLECTOR_DB_BINDING,
      database_name: 'gyblos-collector-mainnet',
      database_id: 'd12917e6-3116-4874-a285-af2d0f9eccca',
      migrations_dir: 'migrations',
    },
  ]);
  assert.deepEqual(mainnet.routes, [
    { pattern: 'collector-mainnet.gyblos.com', custom_domain: true },
  ]);
  assert.deepEqual(mainnet.triggers, config.triggers);
  assert.deepEqual(
    mainnet.ratelimits.map(({ name, simple }) => ({ name, simple })),
    config.ratelimits.map(({ name, simple }) => ({ name, simple })),
  );
  const ids = [...config.ratelimits, ...mainnet.ratelimits].map(
    (limiter) => limiter.namespace_id,
  );
  assert.equal(new Set(ids).size, ids.length);
});

void test("the collector's chain facts are each network's chain facts and its program's treasury", () => {
  for (const network of [DEVNET.network, MAINNET.network]) {
    const chain = SOLANA_CHAINS[network];
    const { programTreasury, ...facts } = COLLECTOR_CHAINS[network];
    assert.deepEqual(facts, {
      network: chain.network,
      caip2: chain.caip2,
      genesis: chain.genesis,
      rpcUrl: chain.rpcUrl,
      usdc: chain.usdc,
      channelProgram: chain.channelProgram,
      feeTreasury: chain.feeTreasury,
    });
    assert.equal(programTreasury, UPTO_PROGRAM.treasuryOwners[network]);
  }
});
