import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { OPENAI_THINKING_SWITCHES } from '@gyblos/engine-openai/constants';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import { record } from '@gyblos/gateway/contract';
import type { Counts } from '@gyblos/gateway/usage';
import type { Engine } from '@gyblos/protocol/engine';
import { creditOfferDigest } from '@gyblos/protocol/free-credit';
import { publicAddressFromHex } from '@gyblos/protocol/public-validation';

import { promotionIssuer } from '../support/gateway-promotion-issuer';
import { nativeSeller } from '../support/gateway-seller';
import { NATIVE_CAPABILITY } from '../support/native-runtime';
import { campaignCache } from './gateway-scale-usage';
import { object, type account } from './gateway-workerd-client';

export function localEngine() {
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

export async function campaignSeller(
  t: TestContext,
  buyerNode: string,
  engine: Engine,
) {
  assert.ok(NATIVE_CAPABILITY.sdk);
  const identity = NATIVE_CAPABILITY.sdk.SecretKey.generate();
  const node = identity.public().toString();
  const previous = WELCOME_NODES[0];
  const original = Object.getOwnPropertyDescriptor(WELCOME_NODES, 0);
  assert.ok(original);
  t.after(() => {
    Object.defineProperty(WELCOME_NODES, 0, original);
  });
  Object.defineProperty(WELCOME_NODES, 0, {
    value: { ...previous, node },
    configurable: true,
  });
  const issuer = promotionIssuer(t, [publicAddressFromHex(buyerNode)]);
  const campaignDigest = await creditOfferDigest(issuer.credit.terms);
  const welcome = await nativeSeller(true, true, true, {
    engine,
    issuer,
    identity: identity.toBytes(),
  });
  t.after(() => welcome.server.close());
  assert.ok(
    issuer.credit.terms.designatedSellers[0] ===
      publicAddressFromHex(welcome.address.id().toString()),
  );
  assert.ok(
    campaignDigest === (await creditOfferDigest(issuer.credit.terms)),
    'Claims and reservations must share one campaign',
  );
  return { issuer, campaignDigest, welcome, model: previous.id };
}

type User = Awaited<ReturnType<typeof account>>;

export async function checkUnclaimed(user: User, model: string, only: boolean) {
  const catalog = await object(await user.models());
  assert.ok(Array.isArray(catalog.data));
  assert.deepEqual(
    catalog.data.filter(record).map((row) => row.funding),
    only ? [] : ['free'],
  );
  const preview = await object(await user.call('trial'));
  assert.equal(preview.state, 'eligible');
  assert.deepEqual(preview.models, [model]);
  const attempt = await user.ask({
    model,
    messages: [{ role: 'user', content: 'Respond briefly.' }],
    max_tokens: 8,
  });
  assert.equal(attempt.status, 402);
  await attempt.body?.cancel();
  const id = attempt.headers.get('x-request-id');
  assert.ok(id);
  const { recent } = await object(await user.call('summary'));
  assert.ok(Array.isArray(recent) && recent.length === 1);
  const [row] = recent.filter(record);
  assert.equal(row?.id, id);
  assert.equal(row?.code, 402);
  assert.equal(row?.funding, 'welcome');
  assert.equal(row?.input, null);
  assert.equal(row?.heldMicros, 0);
  return id;
}

export async function checkMetered(
  user: User,
  id: string,
  counts: Counts,
  model: string,
  trial: boolean,
) {
  const { recent } = await object(await user.call('summary'));
  assert.ok(Array.isArray(recent));
  const matches = recent.filter(record).filter((r) => r.id === id);
  assert.equal(matches.length, 1);
  const [row] = matches;
  assert.equal(row?.keyId, user.keyId);
  assert.equal(row?.model, model);
  assert.equal(row?.code, 200);
  assert.equal(row?.status, 'ok');
  assert.equal(row?.funding, trial ? 'welcome' : 'free');
  assert.equal(row?.input, counts.input);
  assert.equal(row?.output, counts.output);
  assert.equal(row?.cachedInputTokens, counts.cachedInputTokens ?? null);
  assert.equal(row?.heldMicros, 0);
  assert.equal(row?.costMicros, null);
}

export async function checkCampaignUsage(user: User, usage: Counts[]) {
  const { byKey } = await object(await user.call('summary'));
  assert.ok(Array.isArray(byKey) && byKey.length === 1);
  const [row] = byKey.filter(record);
  assert.ok(row);
  assert.equal(row.keyId, user.keyId);
  assert.equal(row.total, usage.length + 1);
  assert.equal(row.success, usage.length);
  assert.equal(row.metered, usage.length);
  for (const [field, value] of Object.entries(campaignCache(usage)))
    assert.equal(row[field], value, field);
}
