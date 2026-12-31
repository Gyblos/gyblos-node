import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadSellerSettings } from '@gyblos/node/seller-settings';

import { startFakeOllama } from '../support/fake-ollama';
import { sellerTransport } from '../support/gateway-seller-transport';
import { paidAcceptanceMeter } from '../support/paid-acceptance-engine';
import { contextTokens, modelId } from './channel-qwen-engine';
import { directFirstByTurn } from './gateway-route-sample';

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
