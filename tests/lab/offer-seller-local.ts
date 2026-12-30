import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

import { parseNodeConfig } from '@gyblos/node/node-config';
import { sellerCapacity } from '@gyblos/node/node-config-limits';
import {
  liveSellerOffer,
  prepareSellerOffers,
} from '@gyblos/node/seller-offers';
import { sellerSettings } from '@gyblos/node/seller-settings';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';
import type { MemorySnapshot } from '@gyblos/runtime/memory';

import { BASE } from '../support/node-config-fixtures';
import { localEngineEndpoint } from './offer-engines-local';

export async function localOffers(t: TestContext) {
  const ollama = await localEngineEndpoint(t, true);
  const llama = await localEngineEndpoint(t, false);
  const config = parseNodeConfig(
    BASE +
      `
[limits]
max_concurrent_requests = 2
[[offers]]
model = "local-free"
custom = true
reasoning = ["off"]
max_concurrent_requests = 1
engine = { kind = "openai", url = "${ollama.base}", upstream_model = "${ollama.model}", context_tokens = 2048 }
free = { daily_token_cap = 200000, per_buyer_cap = 5000 }
[[offers]]
model = "local-paid"
custom = true
reasoning = ["off"]
max_concurrent_requests = 2
engine = { kind = "openai", url = "${llama.base}", upstream_model = "${llama.model}", context_tokens = 2048, thinking = "chat_template" }
price = { input_per_mtok = "1", output_per_mtok = "2", currency = "USDC" }
[offers.promotions]
accepts_gyblos_credits = true
daily_budget_usd = "20"
`,
  );
  assert.ok(config.ok, config.ok ? '' : JSON.stringify(config.issues));
  const settings = sellerSettings(config.config, {}, { paidSelling: true });
  const capacity = sellerCapacity(
    settings.limits,
    settings.offers.map(({ offer }) => offer),
  );
  const snapshot = async (): Promise<MemorySnapshot> => ({
    source: 'linux-memavailable',
    vmAvailableBytes: 8 * 1024 ** 3,
    cgroup: null,
  });
  const { ready, pending } = await prepareSellerOffers(settings, {
    fetch,
    environment: {},
    snapshot,
    record: async () => {},
    capacity,
  });
  assert.deepEqual(
    pending.map(({ settings }) => settings.engine.index),
    [],
  );
  const offers = [];
  for (const entry of ready) {
    const live = await liveSellerOffer(entry, { snapshot, capacity });
    t.after(() => live.observation.stop());
    offers.push(live);
  }
  const [free, paid] = offers;
  assert.ok(free && paid);
  assert.equal(free.offer.kind, OFFER_PRICING_KINDS.FREE);
  assert.equal(paid.offer.kind, OFFER_PRICING_KINDS.PAID);
  const first = free.reserve();
  assert.ok(first);
  assert.equal(free.reserve(), undefined);
  const second = paid.reserve();
  assert.ok(second);
  assert.equal(paid.reserve(), undefined);
  const outputs = await Promise.all(
    [first, second].map(({ engine }) =>
      engine.generate({ prompt: 'Say blue.', maxTokens: 10, signal: t.signal }),
    ),
  );
  assert.ok(outputs.every(({ text }) => text.trim().length > 0));
  const left = paid.reserve();
  const right = paid.reserve();
  assert.ok(left && right);
  assert.equal(free.reserve(), undefined);
  left.release();
  right.release();
  assert.ok(!free.readiness().busy && !paid.readiness().busy);
  t.diagnostic(
    'offers free=1 paid=2 shared=2 generated tokens ' +
      outputs.map((o) => o.usage.outputTokens).join(','),
  );
  return { free, paid };
}
