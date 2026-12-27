import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { startFreeBuyer } from '@gyblos/buyer/free-startup';
import { BUYER_AUTH_ORIGIN } from '@gyblos/config/buyer-auth';
import { solanaChain } from '@gyblos/config/chain';
import { ROLE_FILES, rolePathIn } from '@gyblos/config/home';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { IDENTITY_TRUST_SOURCES } from '@gyblos/core/identity-policy';
import { buyerIdentity, execution } from '@gyblos/gateway/host';
import { signInAcceptanceBuyer } from '@gyblos/lab-harness/acceptance/buyer-session';
import { BUYER_AUTH_ROUTES } from '@gyblos/protocol/buyer-auth';

import { writeBuyerConfig } from './support/buyer-config';
import { BUDGET, remaining } from './support/free-credits-usage-helpers';
import { asMap, setupConsole } from './support/gateway';
import { authorizeConnector } from './support/gateway-login';
import {
  nativeSeller,
  prices,
  trialOnBuyer,
  type NativeSeller,
} from './support/gateway-seller';
import { endpoint, within } from './support/native-fixture';
import { NATIVE_CAPABILITY } from './support/native-runtime';

async function temporaryBuyer(t: test.TestContext) {
  const original = {
    GYBLOS_HOME: process.env.GYBLOS_HOME,
    GYBLOS_LAB_HOME: process.env.GYBLOS_LAB_HOME,
    GYBLOS_CONFIG: process.env.GYBLOS_CONFIG,
  };
  const root = await mkdtemp(join(await realpath(tmpdir()), 'gateway-native-'));
  process.env.GYBLOS_HOME = join(root, 'user');
  process.env.GYBLOS_LAB_HOME = join(root, 'lab');
  delete process.env.GYBLOS_CONFIG;
  let buyer: Awaited<ReturnType<typeof startFreeBuyer>> | undefined;
  t.after(async () => {
    try {
      await buyer?.close();
    } finally {
      for (const name of [
        'GYBLOS_HOME',
        'GYBLOS_LAB_HOME',
        'GYBLOS_CONFIG',
      ] as const) {
        const value = original[name];
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      await rm(root, { force: true, recursive: true });
    }
  });
  return (host: Awaited<ReturnType<typeof startFreeBuyer>>) => {
    buyer = host;
  };
}
void test(
  'hosted chat reaches the pinned Iroh seller with a verified free quote through the wallet-free buyer',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const closeHost = await temporaryBuyer(t);
    const connector = await authorizeConnector(t);
    const { config, server, fixture } = await nativeSeller();
    t.after(() => server.close());
    await writeBuyerConfig(
      rolePathIn(process.env, 'buyer', ROLE_FILES.buyerConfig),
      config,
    );
    const { selection } = config.request;
    const target = {
      id: selection.modelId,
      node: config.sellers[0]!.nodeId,
      variant: selection.variant,
      quantization: selection.quantization,
    };
    const list = async () => [
      { ...target, trial: false, priceCeilings: config.request.priceCeilings },
    ];
    const { db, request, session } = await setupConsole({
      bridge: async (account, command, body, signal) => {
        assert.equal(account.id, '7');
        if (command === 'start' || command === 'poll')
          return connector.run(command, body, signal);
        assert.equal(command, 'chat');
        return host.chat.request(host.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal,
        });
      },
    });
    t.after(() => db.raw.close());
    const cookie = await session();
    connector.check();
    const host = await startFreeBuyer({
      port: 0,
      bind: async (bytes) => endpoint(bytes),
      execution: execution([target], list),
    });
    closeHost(host);
    const key = await asMap(
      await request(
        '/api/console/keys',
        { name: 'Native', external: false, limit: 10 },
        cookie,
      ),
    );
    const body = {
      model: target.id,
      messages: [{ role: 'user', content: 'hello' }],
      max_tokens: 10,
    };
    const rejected = await within(
      request(
        '/v1/chat/completions',
        { ...body, max_tokens: 128 },
        '',
        String(key.secret),
      ),
    );
    assert.equal(fixture.calls(), 0);
    assert.equal(rejected.status, 429);
    assert.equal(rejected.headers.get('x-should-retry'), 'false');
    const limited = await asMap(rejected);
    assert.deepEqual(limited.error, {
      code: 'seller_token_limit',
      message: 'seller_token_limit',
      type: 'gateway_error',
    });
    const response = await within(
      request('/v1/chat/completions', body, '', String(key.secret)),
    );
    assert.equal(response.status, 200);
    const result = await asMap(response);
    assert.ok(Array.isArray(result.choices));
    assert.equal(result.choices[0].message.content, 'answer');
    assert.equal(fixture.calls(), 1);
    const stream = await within(
      request(
        '/v1/chat/completions',
        { ...body, stream: true },
        '',
        String(key.secret),
      ),
    );
    assert.equal(stream.status, 200);
    assert.ok(
      stream.headers.get('content-type')?.startsWith('text/event-stream'),
    );
    const data = await within(stream.text());
    assert.match(data, /data: \[DONE\]/);
    assert.match(data, /answer/);
    assert.equal(fixture.calls(), 2);
    const stats = await asMap(
      await request('/api/console/summary', undefined, cookie),
    );
    assert.ok(Array.isArray(stats.recent));
    assert.equal(stats.recent.length, 3);
    assert.equal(stats.recent[2].status, 'error');
    assert.equal(stats.recent[0].status, 'ok');
    assert.equal(typeof stats.recent[0].output, 'number');
    assert.equal(stats.recent[0].model, target.id);
    assert.ok(!JSON.stringify(stats).includes('hello'));
  },
);

function syntheticIndex(
  t: test.TestContext,
  seller: NativeSeller,
  grant?: Awaited<ReturnType<typeof trialOnBuyer>>,
) {
  const get = globalThis.fetch;
  let reads = 0;
  const chain = solanaChain(SOLANA_NETWORKS.MAINNET);
  t.mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request, init?: RequestInit) => {
      const address = new URL(
        input instanceof Request ? input.url : String(input),
      );
      if (address.hostname === '127.0.0.1' && address.protocol === 'http:')
        return get(input, init);
      if (
        grant &&
        address.origin === BUYER_AUTH_ORIGIN &&
        address.pathname === BUYER_AUTH_ROUTES.CREDIT_STATUS
      )
        return Response.json(grant);
      assert.equal(address.origin, new URL(chain.discoveryUrl).origin);
      const transport = address.searchParams.get('transport');
      assert.equal(transport, 'auto');
      if (address.pathname.endsWith('/models'))
        return Response.json({
          transport,
          models: [{ id: seller.config.request.selection.modelId, sellers: 1 }],
          generatedAt: Date.now(),
        });
      reads++;
      return Response.json({
        sellers: [
          {
            catalog: seller.records.current(),
            presence: await seller.records.presence(),
          },
        ],
        next: null,
        generatedAt: Date.now(),
      });
    },
  );
  return () => reads;
}
async function boundSeller(bytes: number[], seller: NativeSeller) {
  const local = await endpoint(bytes);
  const original = local.connect.bind(local);
  local.connect = async (remote, alpn) => {
    assert.equal(remote.id().toString(), seller.address.id().toString());
    return original(seller.address, alpn);
  };
  return local;
}
for (const trial of [false, true])
  void test(
    trial
      ? 'welcome credit reserves and reports a priced chat with a trusted local seller using open discovery'
      : 'the hosted buyer starts with its default open discovery policy and verifies a signed local listing before a chat',
    { skip: NATIVE_CAPABILITY.transportSkip },
    async (t) => {
      const closeHost = await temporaryBuyer(t);
      const seller = await nativeSeller(true, trial);
      t.after(() => seller.server.close());
      const buyer = await buyerIdentity('42', SOLANA_NETWORKS.MAINNET);
      await signInAcceptanceBuyer();
      const grant = seller.credit
        ? await trialOnBuyer(t, seller, seller.credit, buyer)
        : undefined;
      const reads = syntheticIndex(t, seller, grant);
      let verified = 0;
      const { selection } = seller.config.request;
      const target = {
        id: selection.modelId,
        node: seller.address.id().toString(),
        variant: selection.variant,
        quantization: selection.quantization,
      };
      const policy = execution([target], async () => [
        {
          ...target,
          trial,
          priceCeilings: trial ? prices : seller.config.request.priceCeilings,
        },
      ]);
      const host = await startFreeBuyer({
        port: 0,
        bind: (bytes) => boundSeller(bytes, seller),
        execution: async (context) => {
          const { prepared } = context;
          assert.equal(prepared.config.discovery?.open, true);
          assert.equal(prepared.config.sellers.length, 0);
          assert.ok(prepared.identity);
          prepared.identity = {
            verify: async (subject) => {
              assert.equal(subject.nodeId, target.node);
              assert.equal(subject.owner, seller.fixture.source.catalog.owner);
              verified++;
              return { ok: true, source: IDENTITY_TRUST_SOURCES.REGISTRY };
            },
          };
          return policy(context);
        },
      });
      closeHost(host);
      const response = await within(
        host.chat.request(host.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model: target.id,
            messages: [{ role: 'user', content: 'hello' }],
            max_tokens: 10,
          }),
        }),
      );
      assert.ok(reads() > 0, 'discovery was not consulted');
      assert.ok(verified > 0, 'seller identity was not checked');
      assert.equal(response.status, 200);
      const body = await asMap(response);
      assert.ok(Array.isArray(body.choices));
      assert.equal(body.choices[0].message.content, 'answer');
      assert.equal(seller.fixture.calls(), 1);
      assert.equal(seller.proofs(), 1);
      if (seller.credit) {
        assert.equal(remaining(seller.credit), BUDGET - 8);
        assert.equal(
          seller.credit.dump('credit_reservations')[0]?.state,
          'reported',
        );
      }
    },
  );
