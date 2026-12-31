import assert from 'node:assert/strict';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { startFreeBuyer } from '@gyblos/buyer/free-startup';
import {
  BUYER_FAILOVER,
  type BuyerFailover,
} from '@gyblos/buyer/selection-config';
import { BUYER_AUTH_KEYS, BUYER_AUTH_ORIGIN } from '@gyblos/config/buyer-auth';
import { solanaChain } from '@gyblos/config/chain';
import { ROLE_FILES, rolePathIn } from '@gyblos/config/home';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { IDENTITY_TRUST_SOURCES } from '@gyblos/core/identity-policy';
import { record } from '@gyblos/gateway/contract';
import { execution, offersFrom } from '@gyblos/gateway/host';
import { loginOperator } from '@gyblos/gateway/host-main';
import type { Counts } from '@gyblos/gateway/usage';
import { loadRole } from '@gyblos/node/roles';
import {
  P2P_ROLES,
  SELLER_HTTPS,
  SELLER_POLICY,
} from '@gyblos/protocol/constants';
import type { Engine } from '@gyblos/protocol/engine';

import { fixture, sessionCount } from '../support/buyer-auth-worker';
import { readBuyerConfig, writeBuyerConfig } from '../support/buyer-config';
import { sharedSlot } from '../support/gateway-open';
import {
  nativeListing,
  nativeSeller,
  type NativeSeller,
} from '../support/gateway-seller';
import { endpoint } from '../support/native-fixture';
import { launch, modelId } from './channel-qwen-engine';
import {
  account,
  beginText,
  connect,
  object,
  verifyPoolUsage,
  type PoolRow,
} from './gateway-workerd-client';
import { migrate, startWorker } from './gateway-workerd-runtime';

function observe(engine: Engine) {
  let active = 0;
  let peak = 0;
  let cancelled = 0;
  const measured: Counts[] = [];
  const generate = engine.generate.bind(engine);
  engine.generate = async (input) => {
    active++;
    peak = Math.max(peak, active);
    try {
      const result = await generate(input);
      const { inputTokens, outputTokens, cachedInputTokens } = result.usage;
      measured.push({
        input: inputTokens,
        output: outputTokens,
        cachedInputTokens,
      });
      return result;
    } finally {
      if (input.signal?.aborted) cancelled++;
      active--;
    }
  };
  return { measured, progress: () => ({ active, peak, cancelled }) };
}

async function localDiscovery(
  t: TestContext,
  seller: NativeSeller,
  issuer: ReturnType<typeof fixture>,
) {
  const requests = new Set<string>();
  const discovery = new URL(solanaChain(SOLANA_NETWORKS.MAINNET).discoveryUrl);
  const get = globalThis.fetch;
  const models = [{ id: modelId, sellers: 1 }];
  t.mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.origin === BUYER_AUTH_ORIGIN)
        return issuer.worker.fetch(new Request(input, init), issuer.bindings);
      if (requests.has(url.origin))
        return get(input, { ...init, redirect: 'error' });
      assert.equal(url.origin, discovery.origin);
      if (url.pathname.endsWith('/models')) {
        return Response.json({
          transport: url.searchParams.get(SELLER_HTTPS.transport),
          models,
          generatedAt: Date.now(),
        });
      }
      assert.equal(url.searchParams.get('model'), modelId);
      const listing = await nativeListing(seller);
      const policy = url.searchParams.has(SELLER_POLICY.query)
        ? await seller.policy()
        : undefined;
      return Response.json({
        sellers: [{ ...listing, policy }],
        next: null,
        generatedAt: Date.now(),
      });
    },
  );
  const { selection } = seller.config.request;
  const node = seller.address.id().toString();
  const offers = offersFrom(
    [
      {
        id: modelId,
        node,
        variant: selection.variant,
        quantization: selection.quantization,
      },
    ],
    [seller.fixture.source.catalog],
    false,
  );
  assert.equal(offers.length, 1);
  assert.equal(offers[0]?.trial, false);
  const calls: { slot: string; status: number }[] = [];
  return { requests, calls, policy: execution(offers, async () => offers) };
}

type Runtime = Awaited<ReturnType<typeof startWorker>>;
type Slot = ReturnType<typeof sharedSlot>;
type Pool = Awaited<ReturnType<typeof localDiscovery>>;

async function joinPool(
  slot: Slot,
  seller: NativeSeller,
  pool: Pool,
  edge: Runtime['edge'],
  resources: AsyncDisposableStack,
) {
  const buyer = await startFreeBuyer({
    port: 0,
    bind: async (bytes) => {
      const client = await endpoint(bytes);
      const dial = client.connect.bind(client);
      client.connect = async (remote, alpn) => {
        assert.equal(remote.id().toString(), seller.address.id().toString());
        return dial(seller.address, alpn);
      };
      return client;
    },
    execution: async (ctx) => {
      ctx.prepared.identity = {
        verify: async (subject) => {
          assert.equal(subject.nodeId, seller.address.id().toString());
          assert.equal(subject.owner, seller.fixture.source.catalog.owner);
          return { ok: true, source: IDENTITY_TRUST_SOURCES.REGISTRY };
        },
      };
      return pool.policy(ctx);
    },
  });
  resources.defer(() => buyer.close());
  pool.requests.add(new URL(buyer.url).origin);
  const host = await connect(edge, slot, async (command, body, signal) => {
    if (command === 'models')
      return Response.json({ models: [{ id: modelId, trial: false }] });
    assert.equal(command, 'chat');
    assert.ok(record(body) && !('promotion' in body));
    const reply = await buyer.chat.request(buyer.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    pool.calls.push({ slot: slot.id, status: reply.status });
    return reply;
  });
  resources.defer(() => host.close());
}

async function members(
  t: TestContext,
  root: string,
  slots: Slot[],
  edge: Runtime['edge'],
  seller: NativeSeller,
  resources: AsyncDisposableStack,
  failover: BuyerFailover,
) {
  const original = Object.getOwnPropertyDescriptor(BUYER_AUTH_KEYS, 0);
  assert.ok(original);
  resources.defer(() => {
    Object.defineProperty(BUYER_AUTH_KEYS, 0, original);
  });
  const issuer = fixture(t);
  issuer.state.now = Date.now();
  Object.defineProperty(BUYER_AUTH_KEYS, 0, {
    value: issuer.key,
    configurable: true,
  });
  const pool = await localDiscovery(t, seller, issuer);
  const buyers = new Set<string>();
  for (const name of [
    'GYBLOS_HOME',
    'GYBLOS_LAB_HOME',
    'GATEWAY_ACCOUNT',
    'GATEWAY_OPERATOR_ID',
    'GATEWAY_WELCOME',
  ] as const) {
    const initial = process.env[name];
    resources.defer(() => {
      if (initial === undefined) delete process.env[name];
      else process.env[name] = initial;
    });
  }
  for (const slot of slots) {
    process.env.GYBLOS_HOME = join(root, slot.id);
    process.env.GYBLOS_LAB_HOME = join(root, slot.id + '-lab');
    process.env.GATEWAY_ACCOUNT = slot.id;
    process.env.GATEWAY_OPERATOR_ID = String(issuer.state.id);
    process.env.GATEWAY_WELCOME = '0';
    await loginOperator({
      display: () => {},
      wait: async (ms) => {
        await delay(ms, undefined, { signal: t.signal });
        issuer.state.now = Date.now();
      },
    });
    buyers.add((await loadRole(P2P_ROLES.BUYER, process.env)).nodeId);
    const path = rolePathIn(
      process.env,
      P2P_ROLES.BUYER,
      ROLE_FILES.buyerConfig,
    );
    await writeBuyerConfig(path, {
      ...(await readBuyerConfig(path)),
      failover,
    });
    await joinPool(slot, seller, pool, edge, resources);
  }
  assert.equal(buyers.size, 2);
  assert.equal(sessionCount(issuer.database), 2);
  return pool.calls;
}

async function localPool(
  t: TestContext,
  resources: AsyncDisposableStack,
  capacity: 1 | 2,
  failover: BuyerFailover = BUYER_FAILOVER.SAFE,
) {
  t.after(() => resources.disposeAsync());
  const dir = resources.use(
    await mkdtempDisposable(join(tmpdir(), 'gateway-ollama-pool-')),
  );
  const engine = await launch(t, true, { slots: capacity, timeoutMs: 220000 });
  const { progress, measured } = observe(engine);
  const seller = await nativeSeller(true, false, false, {
    engine,
    capacity,
  });
  resources.defer(() => seller.server.close());
  const slots = [sharedSlot(), sharedSlot('free-b')];
  const { edge, github } = await startWorker(dir.path, {
    invitees: [213],
    slots,
  });
  resources.defer(() => edge.dispose());
  await migrate(edge, 'gateway', 'DB');
  const calls = await members(
    t,
    dir.path,
    slots,
    edge,
    seller,
    resources,
    failover,
  );
  const a = await account(edge, github, 213, false, '213');
  const b = await account(edge, github, 213, false, '213');
  assert.notEqual(a.keyId, b.keyId);
  const socket = await edge.unsafeGetDirectURL();
  const begin = (owner: typeof a) =>
    beginText(socket, owner, resources, {
      model: modelId,
      messages: [
        {
          role: 'user',
          content:
            'List integers 1 through 500 in ascending order. Put a comma and a space between each pair. Include no explanation.',
        },
      ],
      max_tokens: 256,
    });
  async function released() {
    const end = Date.now() + 10000;
    while (progress().active && Date.now() < end) await delay(25);
    assert.deepEqual(progress(), { active: 0, peak: capacity, cancelled: 1 });
  }
  async function finish(...requests: PoolRow[]) {
    assert.equal(calls.length, 3);
    await verifyPoolUsage(a, b, requests);
    const db = await edge.getD1Database('DB');
    for (const table of ['credit_ledger', 'credit_orders', 'managed_calls'])
      assert.equal(
        await db.prepare('SELECT COUNT(*) AS n FROM ' + table).first('n'),
        0,
      );
    for (const user of [a, b]) {
      await object(await user.call('keys/revoke', { id: user.keyId }));
      assert.equal((await user.models()).status, 401);
    }
    github.check();
    t.diagnostic(
      JSON.stringify({ ...progress(), complete: measured.length, measured }),
    );
  }
  return { a, b, begin, released, finish, progress, measured, calls };
}

void test(
  'two keys in one invited workspace share one Iroh seller with two local Qwen generations and one disconnect',
  { timeout: 120000 },
  async (t) => {
    await using resources = new AsyncDisposableStack();
    const { a, b, begin, released, finish, progress, measured } =
      await localPool(t, resources, 2);
    const [first, second] = await Promise.all([begin(a), begin(b)]);
    assert.notEqual(first.id, second.id);
    assert.equal(progress().active, 2);
    const survivor = second.finish();
    first.cancel();
    const tokens = await survivor;
    await released();
    assert.equal(measured.length, 1);
    assert.ok(tokens.output > 100);
    assert.deepEqual(tokens, measured[0]);
    const next = await begin(a);
    const replacement = await next.finish();
    assert.equal(measured.length, 2);
    assert.deepEqual(replacement, measured[1]);
    await finish(
      [first.id, a, 'cancelled'],
      [second.id, b, 'ok', tokens],
      [next.id, a, 'ok', replacement],
    );
  },
);

for (const failover of [BUYER_FAILOVER.SAFE, BUYER_FAILOVER.NEVER])
  void test(
    'one busy Iroh seller returns 429 before cancellation and accepts a replacement with failover ' +
      failover,
    { timeout: 120000 },
    async (t) => {
      await using resources = new AsyncDisposableStack();
      const { a, b, begin, released, finish, progress, measured, calls } =
        await localPool(t, resources, 1, failover);
      const first = await begin(a);
      const denied = await b.ask({
        model: modelId,
        messages: [{ role: 'user', content: 'Count from 1 to 25.' }],
        max_tokens: 60,
      });
      assert.equal(new Set(calls.map((x) => x.slot)).size, 2);
      assert.deepEqual(
        calls.map((x) => x.status),
        [200, 429],
      );
      const refusal = await object(denied, 429);
      assert.deepEqual(refusal.error, {
        type: 'gateway_error',
        code: 'limit_reached',
        message: 'limit_reached',
      });
      assert.equal(denied.headers.get('x-should-retry'), 'false');
      const id = denied.headers.get('x-request-id');
      assert.ok(id && id !== first.id);
      assert.deepEqual(progress(), { active: 1, peak: 1, cancelled: 0 });
      first.cancel();
      await released();
      const next = await begin(b);
      const tokens = await next.finish();
      assert.equal(measured.length, 1);
      assert.deepEqual(tokens, measured[0]);
      await finish(
        [first.id, a, 'cancelled'],
        [id, b, 'error'],
        [next.id, b, 'ok', tokens],
      );
    },
  );
