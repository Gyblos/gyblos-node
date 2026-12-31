import assert from 'node:assert/strict';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { startFreeBuyer } from '@gyblos/buyer/free-startup';
import { BUYER_AUTH_KEYS } from '@gyblos/config/buyer-auth';
import { solanaChain } from '@gyblos/config/chain';
import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { IDENTITY_TRUST_SOURCES } from '@gyblos/core/identity-policy';
import { fetchSellers } from '@gyblos/discovery-http';
import { OPENAI_THINKING_SWITCHES } from '@gyblos/engine-openai/constants';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import { record } from '@gyblos/gateway/contract';
import {
  buyerIdentity,
  execution,
  offersFrom,
  sharedPromotions,
} from '@gyblos/gateway/host';
import type { Counts } from '@gyblos/gateway/usage';
import { signInAcceptanceBuyer } from '@gyblos/lab-harness/acceptance/buyer-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { SELLER_HTTPS, SELLER_POLICY } from '@gyblos/protocol/constants';
import { publicAddressFromHex } from '@gyblos/protocol/public-validation';

import { promotionIssuer } from '../support/gateway-promotion-issuer';
import {
  nativeListing,
  nativeSeller,
  temporaryBuyer,
  type NativeSeller,
} from '../support/gateway-seller';
import { endpoint } from '../support/native-fixture';
import {
  account,
  connect,
  meterRequest,
  object,
} from './gateway-workerd-client';
import { migrate, startWorker } from './gateway-workerd-runtime';

function localEngine() {
  const port = Number(process.env.GYBLOS_LAB_VLLM_PORT);
  assert.ok(
    Number.isInteger(port) && port >= 1024 && port <= 65535,
    'Set GYBLOS_LAB_VLLM_PORT to the loopback vLLM port',
  );
  const base = 'http://127.0.0.1:' + port + '/v1';
  const send = globalThis.fetch;
  const engine = createOpenAiEngine(
    {
      base,
      model: 'gyblos-cache-lab',
      contextTokens: 2048,
      recountable: false,
      thinking: OPENAI_THINKING_SWITCHES.CHAT_TEMPLATE,
    },
    async (input, init) => {
      const request = new Request(input, init);
      assert.ok(request.url === base + '/chat/completions');
      const body: unknown = await request.clone().json();
      assert.ok(
        record(body) &&
          record(body.chat_template_kwargs) &&
          body.chat_template_kwargs.enable_thinking === false,
      );
      return send(request, { redirect: 'error' });
    },
  );
  const measured: Counts[] = [];
  const generate = engine.generate.bind(engine);
  engine.generate = async (input) => {
    const result = await generate(input);
    const { inputTokens, outputTokens, cachedInputTokens } = result.usage;
    measured.push({
      input: inputTokens,
      output: outputTokens,
      cachedInputTokens,
    });
    return result;
  };
  return { engine, measured };
}

async function listings(t: test.TestContext, sellers: NativeSeller[]) {
  const baseUrl = solanaChain(SOLANA_NETWORKS.MAINNET).discoveryUrl;
  const get = globalThis.fetch;
  const local = { origin: '' };
  const models = sellers.map((s) => ({
    id: s.config.request.selection.modelId,
    sellers: 1,
  }));
  t.mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin === local.origin)
        return get(input, { ...init, redirect: 'error' });
      assert.ok(url.origin === new URL(baseUrl).origin);
      if (url.pathname.endsWith('/models')) {
        const transport = url.searchParams.get(SELLER_HTTPS.transport);
        assert.equal(transport, SELLER_HTTPS.auto);
        return Response.json({ transport, models, generatedAt: Date.now() });
      }
      const seller = sellers.find(
        (s) =>
          s.config.request.selection.modelId === url.searchParams.get('model'),
      );
      assert.ok(seller);
      const now = Date.now();
      return Response.json({
        sellers: [
          {
            ...(await nativeListing(seller)),
            ...(url.searchParams.has(SELLER_POLICY.query) && {
              policy: await seller.policy(),
            }),
          },
        ],
        next: null,
        generatedAt: now,
      });
    },
  );
  const rows = await Promise.all(
    models.map(async ({ id }) => {
      const page = await fetchSellers({
        baseUrl,
        fetch,
        model: id,
        includePolicy: true,
        now: Date.now,
        timeoutMs: 5000,
      });
      const [verified] = page.sellers;
      assert.ok(verified?.policy);
      return { ...verified.catalog, policy: verified.policy };
    }),
  );
  const { selection } = sellers[0]!.config.request;
  const offers = offersFrom(
    [
      {
        id: selection.modelId,
        node: rows[0]!.nodeId,
        variant: selection.variant,
        quantization: selection.quantization,
      },
    ],
    rows,
    true,
  );
  assert.deepEqual(
    offers.map((o) => o.trial),
    [false, true],
  );
  return { offers, local };
}

async function setup(t: test.TestContext, resources: AsyncDisposableStack) {
  const dir = resources.use(
    await mkdtempDisposable(join(tmpdir(), 'gateway-live-')),
  );
  const { engine, measured } = localEngine();
  const progress = { forwarded: 0, selected: 0, connected: 0 };
  const closeHost = await temporaryBuyer(t);
  const buyerNode = await buyerIdentity('42', SOLANA_NETWORKS.MAINNET);
  const original = Object.getOwnPropertyDescriptor(BUYER_AUTH_KEYS, 0);
  assert.ok(original);
  t.after(() => {
    Object.defineProperty(BUYER_AUTH_KEYS, 0, original);
  });
  await signInAcceptanceBuyer();
  const issuer = promotionIssuer(t, [publicAddressFromHex(buyerNode)]);
  const free = await nativeSeller(true, false, false, { engine });
  t.after(() => free.server.close());
  const welcome = await nativeSeller(true, true, true, {
    engine,
    credit: issuer.credit,
  });
  t.after(() => welcome.server.close());
  const previous = WELCOME_NODES[0];
  const node = welcome.address.id().toString();
  Object.defineProperty(WELCOME_NODES, 0, {
    value: { ...previous, node },
    configurable: true,
  });
  t.after(() => {
    Object.defineProperty(WELCOME_NODES, 0, {
      value: previous,
      configurable: true,
    });
  });
  issuer.credit.terms.designatedSellers[0] = publicAddressFromHex(node);
  const sellers = [free, welcome];
  const { offers, local } = await listings(t, sellers);
  const grants = sharedPromotions(buyerNode);
  const policy = execution(offers, async () => offers, grants);
  const host = await startFreeBuyer({
    port: 0,
    bind: async (bytes) => {
      const client = await endpoint(bytes);
      const connect = client.connect.bind(client);
      client.connect = async (remote, alpn) => {
        const seller = sellers.find(
          (s) => s.address.id().toString() === remote.id().toString(),
        );
        assert.ok(seller);
        const link = await connect(seller.address, alpn);
        progress.connected++;
        return link;
      };
      return client;
    },
    execution: async (ctx) => {
      ctx.prepared.identity = {
        verify: async (subject) => {
          assert.ok(
            sellers.some(
              (s) =>
                s.address.id().toString() === subject.nodeId &&
                s.fixture.source.catalog.owner === subject.owner,
            ),
          );
          return { ok: true, source: IDENTITY_TRUST_SOURCES.REGISTRY };
        },
      };
      progress.selected++;
      return policy(ctx);
    },
  });
  closeHost(host);
  local.origin = new URL(host.url).origin;
  const model = previous.id;
  const freeModel = offers[0]!.id;
  const { edge, github, slot } = await startWorker(dir.path, {
    freeModel,
    model,
    buyerNode,
    signingKey: issuer.signingKey,
    fetch: issuer.fetch,
  });
  resources.defer(() => edge.dispose());
  await migrate(edge, 'gateway', 'DB');
  assert.equal(slot.id, 'free-a');
  const peer = await connect(edge, slot, async (command, body, signal) => {
    if (command === 'models')
      return Response.json({
        buyerNode,
        models: offers.map(({ id, trial, priceCeilings }) => ({
          id,
          trial,
          ...(trial && { prices: priceCeilings }),
        })),
      });
    assert.equal(command, 'chat');
    progress.forwarded++;
    assert.ok(record(body));
    const send = (chat: unknown, id?: string) =>
      host.chat.request(host.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(id && { [BUYER_API.QUEUE_ID_HEADER]: id }),
        },
        body: JSON.stringify(chat),
        signal,
      });
    return 'promotion' in body
      ? grants.send(model, body.promotion, (id) => send(body.chat, id))
      : send(body);
  });
  resources.defer(() => peer.close());
  return {
    edge,
    github,
    credit: issuer.credit,
    model,
    freeModel,
    measured,
    progress,
  };
}

type Row = Record<string, unknown>;
interface CampaignCharge {
  account: number;
  cost: number;
}

function checkCharges(
  charges: CampaignCharge[],
  claims: Row[],
  reservations: Row[],
) {
  assert.equal(claims.length, charges.length);
  assert.equal(reservations.length, charges.length);
  assert.equal(
    new Set(reservations.map((r) => r.grant_id)).size,
    charges.length,
  );
  const matched = new Set<string>();
  for (const { account, cost } of charges) {
    const grant = claims.find(
      (row) => row.github_user_id === account,
    )?.grant_id;
    assert.ok(typeof grant === 'string' && grant.length > 0);
    const reservation = reservations.find((row) => row.grant_id === grant);
    assert.ok(reservation);
    assert.equal(reservation.actual_usd_micros, cost);
    matched.add(grant);
  }
  assert.equal(matched.size, charges.length);
}

void test('promotional verification rejects matching totals posted to the other grant', () => {
  const charges = [
    { account: 1, cost: 117 },
    { account: 2, cost: 125 },
  ];
  const claims = [
    { github_user_id: 2, grant_id: 'second' },
    { github_user_id: 1, grant_id: 'first' },
  ];
  const rows = [
    { grant_id: 'first', actual_usd_micros: 117 },
    { grant_id: 'second', actual_usd_micros: 125 },
  ];
  checkCharges(charges, claims, rows);
  assert.throws(() => checkCharges([charges[0]!, charges[0]!], claims, rows));
  assert.throws(() =>
    checkCharges(charges, claims, [
      { grant_id: 'first', actual_usd_micros: 125 },
      { grant_id: 'second', actual_usd_micros: 117 },
    ]),
  );
});

void test(
  'two GitHub accounts share one loopback buyer and spend only their own credits on local vLLM usage',
  { timeout: 180000 },
  async (t) => {
    await using resources = new AsyncDisposableStack();
    const { edge, github, credit, model, freeModel, measured, progress } =
      await setup(t, resources);
    const identities = [911, 912];
    const users = await Promise.all(
      identities.map((id) => account(edge, github, id)),
    );
    assert.ok(users[0]!.keyId !== users[1]!.keyId);
    const balances: number[] = [];
    for (const user of users) {
      const claim = await object(
        await user.call('trial', { confirm: true, models: [model] }),
      );
      assert.equal(claim.state, 'granted');
      assert.equal(claim.remaining, credit.terms.grantValueUsdMicros);
      balances.push(claim.remaining);
    }
    const calls = [
      { index: 0, trial: false },
      { index: 0, trial: true },
      { index: 1, trial: true },
      { index: 1, trial: false },
      ...Array.from({ length: 5 }, (_, i) => ({ index: i % 2, trial: false })),
    ];
    const charges: CampaignCharge[] = [];
    const cached = [0, 0];
    for (const [turn, { index, trial }] of calls.entries()) {
      credit.clock.now = Date.now();
      const format =
        turn === 7 ? 'messages' : turn === 8 ? 'responses' : undefined;
      const counts = await meterRequest(
        users[index]!,
        trial ? model : freeModel,
        'blue '.repeat(224) + 'Answer yes.',
        () => ({ ...progress, turn, generations: measured.length }),
        format,
      );
      const actual = measured.shift();
      assert.ok(actual);
      const { input, output, cachedInputTokens = 0 } = counts;
      assert.ok(input > 128 && output > 0 && output <= 8);
      assert.equal(input, actual.input);
      assert.equal(output, actual.output);
      assert.equal(counts.cachedInputTokens, actual.cachedInputTokens);
      if (trial)
        assert.ok(
          cachedInputTokens >= 128,
          'Expected a warm prefix and usage details from vLLM',
        );
      const cost = trial ? input - cachedInputTokens + 2 * output : 0;
      if (trial) charges.push({ account: identities[index]!, cost });
      balances[index] = balances[index]! - cost;
      cached[index] = cached[index]! + cachedInputTokens;
      for (const [i, user] of users.entries())
        assert.equal(
          (await object(await user.call('trial'))).remaining,
          balances[i],
        );
      t.diagnostic(
        JSON.stringify({
          account: index + 1,
          format: format ?? 'chat',
          trial,
          input,
          output,
          cachedInputTokens,
          costMicros: cost,
          balances,
        }),
      );
    }
    assert.equal(measured.length, 0);
    const reservations = credit.dump('credit_reservations');
    assert.equal(charges.length, 2);
    checkCharges(charges, credit.dump('credit_claims'), reservations);
    for (const row of reservations) {
      assert.equal(row.state, 'reported');
      assert.equal(row.cached_input_usd_micros_per_million, 0);
    }
    for (const [i, user] of users.entries()) {
      const { byKey } = await object(await user.call('summary'));
      assert.ok(Array.isArray(byKey) && byKey.length === 1);
      assert.equal(byKey[0].total, calls.filter((c) => c.index === i).length);
      assert.equal(byKey[0].cachedInputTokens, cached[i]);
    }
    const db = await edge.getD1Database('DB');
    assert.equal(
      await db.prepare('SELECT count(*) AS n FROM managed_calls').first('n'),
      0,
    );
    github.check();
    for (const user of users) {
      assert.equal(
        (await user.call('keys/revoke', { id: user.keyId })).status,
        200,
      );
      assert.equal((await user.models()).status, 401);
    }
  },
);
