import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DIAGNOSTICS } from '@gyblos/config';
import { OPENAI_LOCAL_READINESS } from '@gyblos/engine-openai/constants';
import { probeSellerEngine } from '@gyblos/node/engine-readiness';
import { OLLAMA_READINESS } from '@gyblos/node/engine-registry-ollama';
import { loadSellerSettings } from '@gyblos/node/seller-settings';

import { startFakeOllama } from '../support/fake-ollama';
import { managedGateway } from '../support/gateway-managed';
import {
  readinessGeneration,
  sellerTransport,
} from '../support/gateway-seller-transport';
import {
  paidAcceptanceEngine,
  paidAcceptanceMeter,
} from '../support/paid-acceptance-engine';
import { contextTokens, modelId } from './channel-qwen-engine';
import { checkRouteCaptures, directFirstByTurn } from './gateway-route-sample';

void test('the local seller uses the same Ollama context as the direct benchmark', async (t) => {
  const upstream = await startFakeOllama();
  t.after(upstream.close);
  await sellerTransport(t, 'https', 'ollama', 'paid', undefined, {
    base: upstream.url,
    served: modelId,
    contextTokens,
    buyerMeter: paidAcceptanceMeter,
    sellerMeter: paidAcceptanceMeter,
  });
  const settings = await loadSellerSettings(process.env, process.cwd(), {
    paidSelling: true,
  });
  assert.equal(settings.offers[0]?.engine.engine.contextTokens, contextTokens);
});

void test('each warm route comparison runs ten pairs in each order and alternates after opening', () => {
  const [opening, ...warm] = directFirstByTurn;
  assert.equal(opening, true);
  assert.equal(warm.filter(Boolean).length, 10);
  assert.equal(warm.filter((direct) => !direct).length, 10);
  for (const [index, direct] of warm.entries())
    assert.notEqual(direct, directFirstByTurn[index]);
});

void test('the benchmark reconciles every charge beyond the recent activity page', async (t) => {
  const gateway = await managedGateway(t);
  await gateway.fund();
  const key = await gateway.spend();
  const ids: string[] = [];
  for (let i = 0; i < directFirstByTurn.length; i++) {
    const reply = await gateway.post(key);
    assert.equal(reply.status, 200);
    const id = reply.headers.get('x-request-id');
    assert.ok(id);
    ids.push(id);
    await reply.body?.cancel();
  }
  const check = (expected: string[], amount = 200, atomic = 197) =>
    checkRouteCaptures(gateway, expected, amount, atomic);
  assert.equal(await check(ids), 4200);
  await assert.rejects(check(ids.slice(1)));
  await assert.rejects(check(['other', ...ids.slice(1)]));
  await assert.rejects(check([ids[1]!, ...ids.slice(1)]));
  await assert.rejects(check(ids, 201));
  await assert.rejects(check(ids, 200, 196));
});

void test('the seller readiness path produces exactly one identifiable probe for either local adapter', async (t) => {
  for (const policy of [
    OLLAMA_READINESS,
    {
      warmup: OPENAI_LOCAL_READINESS,
      residencyMs: OPENAI_LOCAL_READINESS.residencyMs,
      localResources: false,
    },
  ]) {
    const engine = paidAcceptanceEngine().create().engine;
    const spy = t.mock.method(engine, 'generate');
    await probeSellerEngine(engine, t.signal, {
      policy,
      snapshot: async () => ({
        source: DIAGNOSTICS.memorySources.linux,
        vmAvailableBytes: 8 * 1024 ** 3,
        cgroup: null,
      }),
    });
    assert.equal(spy.mock.callCount(), 1);
    const [input] = spy.mock.calls[0]!.arguments;
    assert.equal(readinessGeneration(input, policy.warmup), true);
  }
});

void test('only the private readiness generation is separate from billable engine work during comparisons', () => {
  const policy = OPENAI_LOCAL_READINESS;
  const { prompt, maxTokens } = policy;
  const signal = new AbortController().signal;
  const warm = { prompt, maxTokens, signal };
  assert.equal(readinessGeneration(warm, policy), true);
  assert.equal(readinessGeneration(warm, null), false);
  assert.equal(readinessGeneration({ prompt, maxTokens }, policy), false);
  assert.equal(readinessGeneration({ ...warm, inputTokens: 1 }, policy), false);
  assert.equal(
    readinessGeneration({ ...warm, maxTokens: maxTokens + 1 }, policy),
    false,
  );
  assert.equal(
    readinessGeneration({ ...warm, prompt: 'other' }, policy),
    false,
  );
  assert.equal(
    readinessGeneration({ messages: [], maxTokens, signal }, policy),
    false,
  );
});
