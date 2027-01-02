import assert from 'node:assert/strict';
import {
  lstat,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { MAINNET, MAINNET_USDC } from '@gyblos/config';
import { BUYER_AUTH_KEYS, BUYER_AUTH_ORIGIN } from '@gyblos/config/buyer-auth';
import { solanaChain } from '@gyblos/config/chain';
import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { ROLE_FILES, ROLE_KEY_FILES, rolePathIn } from '@gyblos/config/home';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { safeChat } from '@gyblos/gateway/contract';
import { buyerIdentity } from '@gyblos/gateway/host';
import * as gateway from '@gyblos/gateway/host-main';
import { loadRole } from '@gyblos/node/roles';
import {
  BUYER_AUTH_LIMITS,
  BUYER_AUTH_ROUTES as ROUTE,
} from '@gyblos/protocol/buyer-auth';
import { P2P_ROLES, PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';
import { sellerPolicyProof } from '@gyblos/protocol/seller-policy';

import { fixture } from './support/buyer-auth-worker';
import { readBuyerConfig, writeBuyerConfig } from './support/buyer-config';
import { DISCOVERY_NOW, discoverySeller } from './support/discovery-fixture';
import { asMap } from './support/gateway';

async function isolated(t: test.TestContext) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'shared-buyer-'));
  const prior = process.env;
  t.after(async () => {
    process.env = prior;
    await rm(root, { recursive: true, force: true });
  });
  process.env = {
    PATH: prior.PATH,
    HOME: root,
    GYBLOS_HOME: join(root, 'home'),
    GYBLOS_LAB_HOME: join(root, 'lab'),
    GYBLOS_RPC_URL: 'https://rpc.example.invalid',
    GATEWAY_ACCOUNT: 'free-slot1',
    GATEWAY_OPERATOR_ID: '42',
    GATEWAY_FREE_NODES: JSON.stringify([
      {
        id: 'example',
        node: 'a'.repeat(64),
        variant: null,
        quantization: null,
      },
    ]),
  };
  const issuer = fixture(t);
  issuer.state.now = DISCOVERY_NOW;
  t.mock.method(Date, 'now', () => issuer.state.now);
  const previous = Object.getOwnPropertyDescriptor(BUYER_AUTH_KEYS, 0);
  assert.ok(previous);
  Object.defineProperty(BUYER_AUTH_KEYS, 0, {
    value: issuer.key,
    configurable: true,
  });
  t.after(() => {
    Object.defineProperty(BUYER_AUTH_KEYS, 0, previous);
  });
  const requests: string[] = [];
  const sellers: unknown[] = [];
  t.mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      requests.push(url.pathname);
      if (url.origin === BUYER_AUTH_ORIGIN)
        return issuer.worker.fetch(request, issuer.bindings);
      assert.equal(
        url.origin,
        new URL(solanaChain(SOLANA_NETWORKS.MAINNET).discoveryUrl).origin,
      );
      return Response.json({
        sellers,
        next: null,
        generatedAt: Date.now(),
      });
    },
  );
  const login = () =>
    gateway.loginOperator({
      display(uri, code) {
        assert.equal(uri, BUYER_AUTH_LIMITS.verificationUri);
        assert.equal(code, 'BCDF-1234');
      },
      wait: async (ms) => {
        issuer.state.now += ms;
      },
    });
  const path = (name: string) => rolePathIn(process.env, 'buyer', name);
  return { root, login, path, requests, sellers, state: issuer.state };
}

void test('shared host requires a local operator and a dedicated empty home before joining the bridge', async (t) => {
  const { root, login, requests } = await isolated(t);
  await assert.rejects(gateway.sharedHost());
  await assert.rejects(lstat(join(root, 'home')), { code: 'ENOENT' });
  for (const [name, value] of Object.entries({
    GATEWAY_ACCOUNT: 'free-WRONG',
    GATEWAY_OPERATOR_ID: '042',
    GATEWAY_WELCOME: '1',
    GATEWAY_MANAGED_MODELS: '[]',
    GATEWAY_MERCHANT_ROLE: 'buyer',
    GYBLOS_CONFIG: join(root, 'extra'),
  })) {
    const prior = process.env[name];
    process.env[name] = value;
    await assert.rejects(login());
    if (prior === undefined) delete process.env[name];
    else process.env[name] = prior;
  }
  await assert.rejects(lstat(join(root, 'home')), { code: 'ENOENT' });
  await buyerIdentity('42', SOLANA_NETWORKS.MAINNET);
  await assert.rejects(login());
  assert.deepEqual(requests, []);
});

void test('shared operator login binds a slot and user without storing a wallet or permitting another operator', async (t) => {
  const { login, path, requests, state } = await isolated(t);
  state.id = 43;
  await assert.rejects(login());
  await assert.rejects(gateway.sharedHost());
  assert.deepEqual(requests, [ROUTE.START, ROUTE.COMPLETE, ROUTE.LOGOUT]);
  state.id = 42;
  await login();
  assert.equal(
    await readFile(path(ROLE_FILES.gatewayOwner), 'utf8'),
    'free-slot1:42',
  );
  await assert.rejects(lstat(path(ROLE_KEY_FILES.buyer)), { code: 'ENOENT' });
  await assert.rejects(buyerIdentity('42', SOLANA_NETWORKS.MAINNET));
  process.env.GATEWAY_ACCOUNT = 'free-slot2';
  await assert.rejects(gateway.sharedHost());
  process.env.GATEWAY_ACCOUNT = 'free-slot1';
  process.env.GATEWAY_OPERATOR_ID = '43';
  await assert.rejects(login());
  await assert.rejects(gateway.sharedHost());
  process.env.GATEWAY_OPERATOR_ID = '42';
  await writeFile(path(ROLE_KEY_FILES.buyer), 'synthetic');
  await assert.rejects(gateway.sharedHost());
  assert.equal(requests.length, 5);
});

void test('shared host accepts only models and chat, rechecks operator access and rejects unlisted offers', async (t) => {
  const { login, path, requests } = await isolated(t);
  await login();
  const host = await gateway.sharedHost();
  t.after(() => host.close());
  const signal = new AbortController().signal;
  for (const command of ['start', 'poll', 'receipt', 'claim', 'trial'] as const)
    assert.equal((await host.run(command, {}, signal)).status, 404);
  assert.deepEqual(requests, [ROUTE.START, ROUTE.COMPLETE]);
  assert.deepEqual(await (await host.run('models', {}, signal)).json(), {
    models: [],
  });
  assert.equal(
    (
      await host.run(
        'chat',
        {
          model: 'example',
          messages: [{ role: 'user', content: 'synthetic' }],
        },
        signal,
      )
    ).status,
    404,
  );
  assert.equal(requests.length, 3);
  await rm(path(ROLE_FILES.buyerProfile));
  assert.equal((await host.run('models', {}, signal)).status, 401);
  await assert.rejects(gateway.sharedHost());
  assert.equal(requests.length, 3);
});

void test('a shared operator cannot advertise a paid local policy', async (t) => {
  const { login, path, requests } = await isolated(t);
  await login();
  const file = path(ROLE_FILES.buyerConfig);
  const config = await readBuyerConfig<BuyerSelectionConfig>(file);
  await writeBuyerConfig(file, {
    ...config,
    request: { ...config.request, maxAtomic: '1' },
  });
  await assert.rejects(gateway.sharedHost());
  assert.deepEqual(requests, [ROUTE.START, ROUTE.COMPLETE]);
});

void test('a shared buyer renews a node-bound session and refuses a different local operator even with a matching marker', async (t) => {
  const { login, path, requests, state } = await isolated(t);
  await login();
  state.now += BUYER_AUTH_LIMITS.accessMs;
  const host = await gateway.sharedHost();
  t.after(() => host.close());
  assert.deepEqual(requests, [ROUTE.START, ROUTE.COMPLETE, ROUTE.REFRESH]);
  process.env.GATEWAY_OPERATOR_ID = '43';
  await writeFile(path(ROLE_FILES.gatewayOwner), 'free-slot1:43');
  await assert.rejects(gateway.sharedHost());
  await assert.rejects(login());
  assert.equal(requests.length, 3);
});

void test('a shared host requires the operator node key before joining the bridge', async (t) => {
  const { login, path, requests } = await isolated(t);
  await login();
  await rm(path(ROLE_FILES.nodeKey));
  await assert.rejects(gateway.sharedHost());
  assert.deepEqual(requests, [ROUTE.START, ROUTE.COMPLETE]);
});

void test('host CLI rejects extra arguments and login on personal buyers without contacting any service', async (t) => {
  const { requests } = await isolated(t);
  await assert.rejects(gateway.main(['login', 'extra']));
  process.env.GATEWAY_ACCOUNT = '42';
  await assert.rejects(gateway.main(['login']));
  assert.deepEqual(requests, []);
});

void test('shared discovery admits signed pinned offers only while both prices stay zero', async (t) => {
  const { login, sellers, state, requests } = await isolated(t);
  const seller = await discoverySeller();
  const model = seller.catalog.models[0]!;
  const { modelId: id, variant, quantization } = model;
  process.env.GATEWAY_FREE_NODES = JSON.stringify([
    { id, node: seller.catalog.nodeId, variant, quantization },
  ]);
  await login();
  const host = await gateway.sharedHost();
  t.after(() => host.close());
  const signal = new AbortController().signal;
  const models = async () => (await host.run('models', {}, signal)).json();
  model.pricing.outputAtomicPerMtok = '0';
  sellers.push(await seller.entryAt(3));
  assert.deepEqual(await models(), { models: [{ id, trial: false }] });
  state.now += 31000;
  model.pricing.inputAtomicPerMtok = '1';
  sellers[0] = await seller.entryAt(5);
  assert.deepEqual(await models(), { models: [] });
  assert.equal(
    (
      await host.run(
        'chat',
        { model: id, messages: [{ role: 'user', content: 'synthetic' }] },
        signal,
      )
    ).status,
    404,
  );
  assert.equal(requests.length, 4);
});

void test('shared promotions expose only the public buyer node to the broker and never use the operator grant', async (t) => {
  const { login, path, requests } = await isolated(t);
  await login();
  const signal = new AbortController().signal;
  const profile = await readFile(path(ROLE_FILES.buyerProfile));
  process.env.GATEWAY_SHARED_PROMOTIONS = '1';
  process.env.GATEWAY_FREE_NODES = '[]';
  const host = await gateway.sharedHost();
  t.after(() => host.close());
  const { nodeId } = await loadRole(P2P_ROLES.BUYER);
  assert.match(nodeId, /^[0-9a-f]{64}$/);
  assert.deepEqual(await (await host.run('models', {}, signal)).json(), {
    models: [],
    buyerNode: nodeId,
  });
  assert.equal((await host.run('claim', {}, signal)).status, 404);
  assert.equal((await host.run('trial', {}, signal)).status, 404);
  assert.ok(!requests.includes(ROUTE.CREDIT_STATUS));
  assert.deepEqual(await readFile(path(ROLE_FILES.buyerProfile)), profile);
  process.env.GATEWAY_SHARED_PROMOTIONS = '0';
  await assert.rejects(gateway.sharedHost());
  process.env.GATEWAY_SHARED_PROMOTIONS = '1';
  process.env.GATEWAY_WELCOME = '1';
  await assert.rejects(gateway.sharedHost());
});

void test('shared promotion routing never wraps a zero-priced model or accepts request headers in chat', async (t) => {
  const { login, sellers } = await isolated(t);
  const seller = await discoverySeller();
  const model = seller.catalog.models[0]!;
  model.pricing.outputAtomicPerMtok = '0';
  const { modelId: id, variant, quantization } = model;
  process.env.GATEWAY_FREE_NODES = JSON.stringify([
    { id, node: seller.catalog.nodeId, variant, quantization },
  ]);
  process.env.GATEWAY_SHARED_PROMOTIONS = '1';
  await login();
  sellers.push(await seller.entryAt(3));
  const host = await gateway.sharedHost();
  t.after(() => host.close());
  const signal = new AbortController().signal;
  const chat = { model: id, messages: [{ role: 'user', content: 'hello' }] };
  const promotion = { grant: 'synthetic-invalid', valueUsdMicros: 1 };
  assert.equal(
    (await host.run('chat', { chat, promotion }, signal)).status,
    404,
  );
  assert.throws(() => safeChat({ ...chat, promotion }));
  assert.throws(() => safeChat({ ...chat, 'gyblos-queue-id': 'external' }));
  assert.throws(() => safeChat({ ...chat, headers: {} }));
});

void test('shared discovery requires the signed credit marker and forbids bare chat against a campaign seller', async (t) => {
  const { login, sellers, state } = await isolated(t);
  const previous = WELCOME_NODES[0];
  const { id } = previous;
  const seller = await discoverySeller({
    modelId: id,
    presenceLifetimeMs: PUBLIC_RECORD_LIMITS.presenceLifetimeMs,
  });
  const model = seller.catalog.models[0]!;
  model.quantization = null;
  model.pricing.network = MAINNET;
  model.pricing.asset = MAINNET_USDC;
  Object.defineProperty(WELCOME_NODES, 0, {
    value: { ...previous, node: seller.catalog.nodeId },
    configurable: true,
  });
  t.after(() => {
    Object.defineProperty(WELCOME_NODES, 0, {
      value: previous,
      configurable: true,
    });
  });
  process.env.GATEWAY_SHARED_PROMOTIONS = '1';
  delete process.env.GATEWAY_FREE_NODES;
  await login();
  sellers.push(await seller.entryAt(3));
  const host = await gateway.sharedHost();
  t.after(() => host.close());
  const signal = new AbortController().signal;
  const models = async () =>
    (await asMap(await host.run('models', {}, signal))).models;
  assert.deepEqual(await models(), []);
  state.now += 31000;
  const entry = await seller.entryAt(5);
  const policy = await sellerPolicyProof(
    entry.catalog,
    {
      maxConcurrentRequests: 1,
      offers: [{ maxConcurrentRequests: 1, acceptsGyblosCredits: true }],
    },
    seller.signer,
  );
  assert.ok(policy);
  sellers[0] = { ...entry, policy };
  const { inputAtomicPerMtok, outputAtomicPerMtok } = model.pricing;
  assert.deepEqual(await models(), [
    { id, trial: true, prices: { inputAtomicPerMtok, outputAtomicPerMtok } },
  ]);
  const chat = { model: id, messages: [{ role: 'user', content: 'hello' }] };
  assert.equal((await host.run('chat', chat, signal)).status, 404);
  const promotion = { grant: 'invalid', valueUsdMicros: 100 };
  assert.equal(
    (await host.run('chat', { chat, promotion }, signal)).status,
    400,
  );
  state.now += 31000;
  sellers[0] = { ...(await seller.entryAt(7)), policy };
  assert.deepEqual(await models(), []);
});
