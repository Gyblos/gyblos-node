import assert from 'node:assert/strict';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { startFreeBuyer } from '@gyblos/buyer/free-startup';
import { BUYER_AUTH_KEYS } from '@gyblos/config/buyer-auth';
import { solanaChain } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { IDENTITY_TRUST_SOURCES } from '@gyblos/core/identity-policy';
import { fetchSellers } from '@gyblos/discovery-http';
import { record } from '@gyblos/gateway/contract';
import {
  buyerIdentity,
  execution,
  offersFrom,
  sharedPromotions,
} from '@gyblos/gateway/host';
import { signInAcceptanceBuyer } from '@gyblos/lab-harness/acceptance/buyer-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { SELLER_HTTPS, SELLER_POLICY } from '@gyblos/protocol/constants';

import {
  nativeListing,
  nativeSeller,
  temporaryBuyer,
  type NativeSeller,
} from '../support/gateway-seller';
import { endpoint } from '../support/native-fixture';
import { reviewWelcome } from './gateway-browser-fixture';
import {
  campaignSeller,
  checkMetered,
  checkUnclaimed,
  localEngine,
} from './gateway-campaign';
import { checkCharges, type CampaignCharge } from './gateway-scale-usage';
import {
  account,
  connect,
  meterRequest,
  object,
  trackTrialKey,
} from './gateway-workerd-client';
import { migrate, startWorker } from './gateway-workerd-runtime';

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
    sellers.length === 1
      ? []
      : [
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
    sellers.length === 1 ? [true] : [false, true],
  );
  return { offers, local };
}

const identities = [911, 912];
const invited = process.env.GYBLOS_LAB_GATEWAY_ACCESS === 'invited';
async function setup(
  t: test.TestContext,
  resources: AsyncDisposableStack,
  only: boolean,
) {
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
  const { welcome, issuer, campaignDigest, model } = await campaignSeller(
    t,
    buyerNode,
    engine,
  );
  const sellers = [welcome];
  if (!only) {
    const free = await nativeSeller(true, false, false, { engine });
    t.after(() => free.server.close());
    sellers.unshift(free);
  }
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
  const freeModel = offers[0]!.id;
  const { edge, github, slot } = await startWorker(dir.path, {
    campaignDigest,
    ...(!only && { freeModel }),
    model,
    buyerNode,
    ...(invited && { invitees: identities }),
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
    root: dir.path,
    grants: () => issuer.credit.dump('credit_grants').length,
    credit: issuer.credit,
    model,
    freeModel,
    measured,
    progress,
  };
}

for (const only of invited ? [false] : [false, true])
  void test(
    only
      ? 'two public accounts must each confirm a campaign-only model on local vLLM'
      : invited
        ? 'two invited GitHub accounts use shared free and promotional inference on local vLLM'
        : 'two GitHub accounts share one loopback buyer and spend only their own credits on local vLLM usage',
    { timeout: 180000 },
    async (t) => {
      await using resources = new AsyncDisposableStack();
      const site = await setup(t, resources, only);
      const { edge, github, credit, model, freeModel, measured, progress } =
        site;
      const users = await Promise.all(
        identities.map(async (id) =>
          trackTrialKey(
            resources,
            await account(
              edge,
              github,
              id,
              false,
              invited ? String(id) : undefined,
            ),
          ),
        ),
      );
      assert.ok(users[0]!.keyId !== users[1]!.keyId);
      const seen = new Set(
        await Promise.all(
          users.map((user) => checkUnclaimed(user, model, only)),
        ),
      );
      assert.equal(seen.size, 2);
      assert.equal(credit.dump('credit_grants').length, 0);
      assert.equal(credit.dump('credit_reservations').length, 0);
      assert.equal(progress.forwarded, 0);
      const balances: number[] = [];
      const web = process.env.GYBLOS_LAB_GATEWAY_BROWSER === '1';
      for (const [index, user] of users.entries()) {
        const id = identities[index]!;
        if (web)
          await reviewWelcome(site, id, invited ? String(id) : 'public-' + id);
        const claim = await object(
          await user.call(
            'trial',
            web ? undefined : { confirm: true, models: [model] },
          ),
        );
        assert.equal(claim.state, 'granted');
        assert.equal(claim.remaining, credit.terms.grantValueUsdMicros);
        balances.push(claim.remaining);
        const { data } = await object(await user.models());
        assert.ok(Array.isArray(data));
        assert.deepEqual(
          data.filter(record).map((row) => row.funding),
          only ? ['welcome'] : ['free', 'welcome'],
        );
      }
      const calls = [
        { index: 0, trial: false },
        { index: 0, trial: true },
        { index: 1, trial: true },
        { index: 1, trial: false },
        ...Array.from({ length: 5 }, (_, i) => ({
          index: i % 2,
          trial: false,
        })),
      ].filter((row) => !only || row.trial);
      const charges: CampaignCharge[] = [];
      const cached = [0, 0];
      for (const [turn, { index, trial }] of calls.entries()) {
        const format =
          turn === 7 ? 'messages' : turn === 8 ? 'responses' : undefined;
        const { id, counts } = await meterRequest(
          users[index]!,
          trial ? model : freeModel,
          'blue '.repeat(trial && index === 1 ? 201 : 224) + 'Answer yes.',
          () => ({ ...progress, turn, generations: measured.length }),
          format,
        );
        assert.ok(!seen.has(id));
        seen.add(id);
        await checkMetered(
          users[index]!,
          id,
          counts,
          trial ? model : freeModel,
          trial,
        );
        const actual = measured.shift();
        assert.ok(actual);
        const { input, output, cachedInputTokens = 0 } = counts;
        assert.ok(input > 128 && output > 0 && output <= 8);
        assert.equal(input, actual.input);
        assert.equal(output, actual.output);
        assert.equal(counts.cachedInputTokens, actual.cachedInputTokens);
        if (trial && turn > 0)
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
      assert.notEqual(charges[0]?.cost, charges[1]?.cost);
      checkCharges(charges, credit.dump('credit_claims'), reservations);
      for (const row of reservations) {
        assert.equal(row.state, 'reported');
        assert.equal(row.cached_input_usd_micros_per_million, 0);
      }
      for (const [i, user] of users.entries()) {
        const { byKey } = await object(await user.call('summary'));
        assert.ok(Array.isArray(byKey) && byKey.length === 1);
        const successes = calls.filter((c) => c.index === i).length;
        assert.equal(byKey[0].total, successes + 1);
        assert.equal(byKey[0].success, successes);
        assert.equal(byKey[0].cachedInputTokens, cached[i]);
      }
      const db = await edge.getD1Database('DB');
      assert.equal(
        await db.prepare('SELECT count(*) AS n FROM managed_calls').first('n'),
        0,
      );
      github.check();
    },
  );
