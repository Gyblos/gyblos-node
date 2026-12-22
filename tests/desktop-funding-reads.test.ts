import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { configuredBuyerAccess } from '@gyblos/buyer/desktop-api';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { proxiedRpcFetch } from '@gyblos/buyer/rpc-route';
import { MAINNET_RPC_URL, TIMEOUTS } from '@gyblos/config';
import { solanaChain } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { RPC_PROXY_URL } from '@gyblos/config/rpc-proxy';
import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';
import { FUNDING_BALANCE_DIAGNOSTICS } from '@gyblos/desktop/funding-constants';
import { fundingHandlers } from '@gyblos/desktop/funding-handlers';
import {
  fundingBalanceReport,
  fundingReads,
} from '@gyblos/desktop/funding-reads';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { X402Client } from '@gyblos/desktop/x402-client';
import { setupRole } from '@gyblos/node/roles';
import { BUYER_API, type BuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import {
  MODEL_IDS,
  P2P_ROLES,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

const mainnet = solanaChain(SOLANA_NETWORKS.MAINNET);
const OTHER = '11111111111111111111111111111111';
const LISTED = 'cd'.repeat(32);
const TOKEN = 'synthetic-owner-token-for-balance';
const CODES = FUNDING_BALANCE_DIAGNOSTICS.codes;
const PHASES = FUNDING_BALANCE_DIAGNOSTICS.phases;
const event = { sender: {}, senderFrame: {} };

function chainAnswer(body: string, payer: string) {
  const {
    id,
    method,
    params,
  }: { id: string; method: string; params: unknown } = JSON.parse(body);
  const wallet = Array.isArray(params) && params[0] === payer;
  const account = {
    lamports: wallet ? 7_000_000 : 2_039_280,
    owner: TOKEN_PROGRAM_ADDRESS,
    executable: false,
    data: {
      program: 'spl-token',
      parsed: {
        type: 'account',
        info: {
          owner: payer,
          mint: mainnet.usdc,
          state: 'initialized',
          tokenAmount: { amount: '2000000' },
        },
      },
    },
  };
  return Response.json({
    jsonrpc: '2.0',
    id,
    result:
      method === 'getGenesisHash'
        ? mainnet.genesis
        : { context: { slot: 1 }, value: account },
  });
}

async function desktop(
  t: TestContext,
  sink?: (record: DiagnosticRecord) => void,
) {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), 'gyblos-desktop-funding-')),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: join(directory, 'profile') };
  t.mock.property(process, 'env', {
    ...process.env,
    ...environment,
    GYBLOS_RPC_URL: MAINNET_RPC_URL,
  });
  const role = await setupRole({ role: P2P_ROLES.BUYER, mint: mainnet.usdc });
  assert.ok(role.role === P2P_ROLES.BUYER);
  const up = { public: true, proxy: true, held: Promise.resolve() };
  const sent: string[] = [];
  const chain = async (url: string, init?: RequestInit) => {
    sent.push(url);
    await up.held;
    if (url === RPC_PROXY_URL ? up.proxy : up.public)
      return chainAnswer(String(init?.body), role.buyer);
    return new Response('', { status: 429, headers: { 'retry-after': '0' } });
  };
  const direct = globalThis.fetch;
  t.mock.method(
    globalThis,
    'fetch',
    (input: URL | string, init?: RequestInit) =>
      String(input) === MAINNET_RPC_URL
        ? chain(MAINNET_RPC_URL, init)
        : direct(input, init),
  );
  const selection = {
    modelId: MODEL_IDS.QWEN3_0_6B,
    variant: null,
    quantization: null,
  };
  const access = configuredBuyerAccess(
    {
      selection,
      maxTokens: 128,
      maxAtomic: '0',
      network: mainnet.caip2,
      asset: mainnet.usdc,
      reasoning: REASONING_LEVELS.OFF,
      lowestReasoning: null,
    } as Parameters<typeof configuredBuyerAccess>[0],
    role,
    TOKEN,
    undefined,
    undefined,
    proxiedRpcFetch({ token: () => 'synthetic', drop: () => {} }, chain),
  );
  const buyer = await startFreeBuyerHttp(
    async () => assert.fail('a balance read runs no inference'),
    { selection, maxTokens: 128 },
    { port: 0, ...access },
  );
  t.after(() => buyer.close());
  const client = new X402Client(
    new X402Budget({ read: async () => undefined, write: async () => {} }),
    direct,
    SOLANA_NETWORKS.MAINNET,
  );
  const policy = await client.connect(buyer.url, TOKEN, true);
  const state = {
    policy: policy as BuyerApiPolicy | null,
    policyId: policy.policyId,
    payer: policy.payer,
  };
  const broken = { channel: false };
  const handlers = fundingHandlers({
    accepts: () => true,
    fundable: async () => true,
    policy: () => state.policy && { ...state.policy, payer: state.payer },
    ...fundingReads(environment, (payer) => client.walletBalance(payer)),
    observed: fundingBalanceReport(sink),
    resolveOffer: async (id) =>
      id === LISTED
        ? {
            ...selection,
            owner: OTHER,
            nodeId: LISTED,
            contextTokens: 4096,
            expiresAt: Date.now() + 60_000,
            inputAtomicPerMtok: '1',
            outputAtomicPerMtok: '1',
          }
        : undefined,
    remaining: async () => ({ blocker: null, channelRemainingAtomic: null }),
    switching: async () => {
      if (broken.channel) throw new Error('synthetic journal failure');
      return null;
    },
    copy: () => {},
    open: async () => {},
  });
  return {
    up,
    sent,
    state,
    broken,
    handlers,
    buyer,
    client,
    environment,
    role,
  };
}

void test('the desktop balance goes through the RPC proxy, so a rate-limited public endpoint does not hide it', async (t) => {
  const { up, sent, handlers } = await desktop(t);
  up.public = false;
  const funding = await handlers.balance(event, []);
  assert.equal(funding?.balanceAtomic, '2000000');
  assert.equal(funding.solLamports, '7000000');
  assert.deepEqual([...new Set(sent)], [RPC_PROXY_URL]);
  assert.equal(sent.length, 4);
});

void test('the desktop balance uses the public endpoint while the RPC proxy refuses', async (t) => {
  const { up, sent, handlers } = await desktop(t);
  up.proxy = false;
  const funding = await handlers.balance(event, []);
  assert.equal(funding?.balanceAtomic, '2000000');
  assert.equal(funding.solLamports, '7000000');
  assert.ok(sent.includes(RPC_PROXY_URL));
  assert.equal(sent.at(-1), MAINNET_RPC_URL);
});

void test('the desktop reads the public endpoint itself while the buyer cannot answer', async (t) => {
  const { sent, handlers, buyer } = await desktop(t);
  await buyer.close();
  const funding = await handlers.balance(event, []);
  assert.equal(funding?.balanceAtomic, '2000000');
  assert.equal(funding.solLamports, '7000000');
  assert.deepEqual([...new Set(sent)], [MAINNET_RPC_URL]);
});

void test('the buyer is never asked for the balance of a wallet it does not pay from', async (t) => {
  const { sent, client } = await desktop(t);
  assert.equal(await client.walletBalance(OTHER), null);
  client.disconnect();
  assert.equal(await client.walletBalance(OTHER), null);
  assert.deepEqual(sent, []);
});

void test('a slow balance read never makes the buyer refuse to change its paying wallet', async (t) => {
  const { up, sent, client, state, buyer } = await desktop(t);
  let release = () => {};
  up.held = new Promise((resolve) => {
    release = resolve;
  });
  const read = client.walletBalance(state.payer);
  while (!sent.length) await new Promise((resolve) => setImmediate(resolve));
  const idle = buyer.pauseWhenIdle();
  release();
  assert.equal((await read)?.balanceAtomic, '2000000');
  assert.equal(idle, true);
});

void test('the buyer answers its balance only to its owner under the current policy', async (t) => {
  const { sent, buyer, state } = await desktop(t);
  const url = new URL(BUYER_API.BALANCE_PATH, buyer.url);
  const ask = (headers: Record<string, string>, method = 'GET') =>
    fetch(url, { method, headers }).then((response) => response.status);
  const owner = { authorization: 'Bearer ' + TOKEN };
  const current = { 'if-match': '"' + state.policyId + '"' };
  assert.equal(await ask(current), 401);
  assert.equal(await ask({ ...owner }), 412);
  assert.equal(await ask({ ...owner, 'if-match': '"stale"' }), 412);
  assert.equal(
    await ask({ ...owner, ...current, origin: 'https://example.com' }),
    403,
  );
  assert.equal(await ask({ ...owner, ...current }, 'POST'), 400);
  assert.deepEqual(sent, []);
  assert.equal(await ask({ ...owner, ...current }), 200);
});

void test('the desktop waits for the slowest read the buyer allows instead of starting its own', async (t) => {
  const { client, state } = await desktop(t);
  const waits: number[] = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    waits.push(ms);
    return timeout(ms);
  });
  assert.ok(await client.walletBalance(state.payer));
  const calls = waits.filter((ms) => ms === TIMEOUTS.rpc);
  assert.equal(calls.length, 4);
  assert.ok(Math.max(...waits) > TIMEOUTS.rpc * 2);
});

void test('a missing buyer is recorded once, and a working reader does not repeat a failing one', async (t) => {
  const records: DiagnosticRecord[] = [];
  const { handlers, state, broken } = await desktop(
    t,
    (record) => void records.push(record),
  );
  const codes = () => records.map(({ phase, code }) => [phase, code]);
  broken.channel = true;
  for (let i = 0; i < 3; i++) {
    assert.equal(await handlers.balance(event, [LISTED]), null);
    assert.ok(await handlers.balance(event, []));
  }
  assert.deepEqual(codes(), [[PHASES.CHANNEL, CODES.CHANNEL_UNAVAILABLE]]);
  state.policy = null;
  assert.equal(await handlers.balance(event, []), null);
  assert.equal(await handlers.balance(event, []), null);
  assert.deepEqual(codes().slice(1), [
    [PHASES.SOURCE, CODES.BUYER_UNAVAILABLE],
  ]);
});

void test('a balance that fails after its chain read records the step that failed, once', async (t) => {
  const records: DiagnosticRecord[] = [];
  const { handlers, broken } = await desktop(
    t,
    (record) => void records.push(record),
  );
  broken.channel = true;
  for (let i = 0; i < 3; i++)
    assert.equal(await handlers.balance(event, [LISTED]), null);
  assert.deepEqual(
    records.map(({ phase, code }) => [phase, code]),
    [[PHASES.CHANNEL, CODES.CHANNEL_UNAVAILABLE]],
  );
});

void test('a failed desktop balance read leaves one content-free record until it recovers', async (t) => {
  const records: DiagnosticRecord[] = [];
  const { up, handlers, state, environment, role } = await desktop(
    t,
    (record) => void records.push(record),
  );
  const codes = () => records.map(({ phase, code }) => [phase, code]);
  up.public = false;
  up.proxy = false;
  assert.equal((await handlers.balance(event, []))?.balanceAtomic, null);
  await handlers.balance(event, []);
  assert.deepEqual(codes(), [[PHASES.READ, CODES.USDC_UNAVAILABLE]]);
  up.public = true;
  assert.equal((await handlers.balance(event, []))?.balanceAtomic, '2000000');
  assert.equal(records.length, 1);
  up.public = false;
  await handlers.balance(event, []);
  assert.equal(records.length, 2);
  assert.equal(await handlers.balance(event, ['ab'.repeat(32)]), null);
  assert.deepEqual(codes().at(-1), [PHASES.SOURCE, CODES.SELLER_UNRESOLVED]);
  state.payer = OTHER;
  assert.equal(await handlers.balance(event, []), null);
  assert.deepEqual(codes().at(-1), [PHASES.SOURCE, CODES.SOURCE_UNAVAILABLE]);
  const text = JSON.stringify(records);
  for (const secret of [
    role.buyer,
    OTHER,
    role.nodeId,
    mainnet.usdc,
    MAINNET_RPC_URL,
    environment.GYBLOS_HOME,
    TOKEN,
    '2000000',
  ])
    assert.equal(text.includes(secret), false);
});
