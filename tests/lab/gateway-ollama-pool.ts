import assert from 'node:assert/strict';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { startFreeBuyer } from '@gyblos/buyer/free-startup';
import { BUYER_AUTH_KEYS, BUYER_AUTH_ORIGIN } from '@gyblos/config/buyer-auth';
import { solanaChain } from '@gyblos/config/chain';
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
import { sharedSlot } from '../support/gateway-open';
import {
  nativeListing,
  nativeSeller,
  type NativeSeller,
} from '../support/gateway-seller';
import { endpoint } from '../support/native-fixture';
import { launch, modelId } from './channel-qwen-engine';
import { account, beginText, connect, object } from './gateway-workerd-client';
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
  return { requests, policy: execution(offers, async () => offers) };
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
    return buyer.chat.request(buyer.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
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
    await joinPool(slot, seller, pool, edge, resources);
  }
  assert.equal(buyers.size, 2);
  assert.equal(sessionCount(issuer.database), 2);
}

async function localPool(
  t: TestContext,
  resources: AsyncDisposableStack,
  capacity: 1 | 2,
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
  await members(t, dir.path, slots, edge, seller, resources);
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
  async function finish() {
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
  return { a, b, begin, released, finish, progress, measured };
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
    assert.equal(tokens.input, measured[0]?.input);
    assert.equal(tokens.output, measured[0]?.output);
    assert.equal(tokens.cachedInputTokens, measured[0]?.cachedInputTokens);
    const next = await begin(a);
    const replacement = await next.finish();
    assert.equal(replacement.input, measured[1]?.input);
    assert.equal(replacement.output, measured[1]?.output);
    assert.equal(replacement.cachedInputTokens, measured[1]?.cachedInputTokens);
    assert.equal(measured.length, 2);
    const summary = await object(await a.call('summary'));
    assert.ok(Array.isArray(summary.recent));
    const rows = summary.recent.filter(record);
    assert.equal(rows.length, 3);
    for (const [req, key, status, counts] of [
      [first, a, 'cancelled', null],
      [second, b, 'ok', measured[0]],
      [next, a, 'ok', measured[1]],
    ] as const) {
      const row = rows.find((r) => r.id === req.id);
      assert.equal(row?.status, status);
      assert.equal(row?.keyId, key.keyId);
      assert.equal(row?.funding, 'free');
      assert.equal(row?.heldMicros, 0);
      assert.equal(row?.input, counts?.input ?? null);
      assert.equal(row?.output, counts?.output ?? null);
      assert.equal(row?.cachedInputTokens, counts?.cachedInputTokens ?? null);
    }
    assert.ok(Array.isArray(summary.byKey));
    const byKey = summary.byKey.filter(record);
    for (const [key, total, counts] of [
      [a, 2, measured[1]],
      [b, 1, measured[0]],
    ] as const) {
      const stat = byKey.find((item) => item.keyId === key.keyId);
      assert.equal(stat?.total, total);
      assert.equal(stat?.success, 1);
      assert.equal(stat?.metered, 1);
      assert.equal(stat?.input, counts?.input);
      assert.equal(stat?.output, counts?.output);
    }
    await finish();
  },
);

void test(
  'one busy Iroh seller returns 429 to the second shared buyer and accepts it after cancellation',
  { timeout: 120000 },
  async (t) => {
    await using resources = new AsyncDisposableStack();
    const { a, b, begin, released, finish, progress, measured } =
      await localPool(t, resources, 1);
    const first = await begin(a);
    const denied = await b.ask({
      model: modelId,
      messages: [{ role: 'user', content: 'Count from 1 to 25.' }],
      max_tokens: 60,
    });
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
    assert.equal(tokens.output, measured[0]?.output);
    const summary = await object(await a.call('summary'));
    assert.ok(Array.isArray(summary.recent));
    const rows = summary.recent.filter(record);
    assert.equal(rows.length, 3);
    for (const [request, key, status, code] of [
      [first.id, a, 'cancelled', 200],
      [id, b, 'error', 429],
      [next.id, b, 'ok', 200],
    ] as const) {
      const row = rows.find((r) => r.id === request);
      assert.equal(row?.keyId, key.keyId);
      assert.equal(row?.status, status);
      assert.equal(row?.code, code);
      assert.equal(row?.funding, 'free');
      assert.equal(row?.heldMicros, 0);
      assert.equal(row?.input, status === 'ok' ? tokens.input : null);
      assert.equal(row?.output, status === 'ok' ? tokens.output : null);
    }
    await finish();
  },
);
