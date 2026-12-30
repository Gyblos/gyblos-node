import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { FreeSellerLedger } from '@gyblos/core/free-admission';
import { createBuyerBatchSession } from '@gyblos/node/batch-buyer';
import { createSellerBatchSession } from '@gyblos/node/batch-seller';
import { createSellerFreeOffers } from '@gyblos/node/free-offers';
import { parseNodeConfig } from '@gyblos/node/node-config';
import { listedPrices } from '@gyblos/node/seller-offer';
import {
  CACHE_USAGE_OPTION,
  FREE_CHAT_ROLES,
  OFFER_PRICING_KINDS,
} from '@gyblos/protocol/constants';
import {
  buildFreeExecutionRequest,
  matchFreeExecutionResponse,
} from '@gyblos/protocol/free-execution';

import { batchOfferFixture } from '../support/batch-iroh-offer';
import { batchLoopback } from '../support/batch-loopback';
import { BASE } from '../support/node-config-fixtures';
import { localEngineEndpoint } from './offer-engines-local';
import { validatorChannel } from './offer-validator-local';
import { warmedOffers } from './offer-warming-local';

const cases = [
  { name: 'omitted', price: undefined, cents: 104 },
  { name: 'equal', price: '1', cents: 104 },
  { name: 'discount', price: '0.25', cents: 26 },
  { name: 'zero', price: '0', cents: 0 },
];

async function cacheEngine(t: TestContext) {
  if (process.env.GYBLOS_LAB_OLLAMA === '1') {
    assert.equal(process.env.GYBLOS_LAB_VLLM_PORT, undefined);
    assert.ok(process.env.OLLAMA_MODELS);
    return localEngineEndpoint(t, true);
  }
  assert.equal(process.env.GYBLOS_LAB_OLLAMA, undefined);
  if (process.env.GYBLOS_LAB_VLLM_PORT === undefined) {
    assert.ok(process.env.GYBLOS_LAB_GGUF);
    return localEngineEndpoint(t, false);
  }
  const port = Number(process.env.GYBLOS_LAB_VLLM_PORT);
  assert.ok(Number.isInteger(port) && port > 1023 && port <= 65535);
  return {
    model: 'gyblos-cache-lab',
    base: 'http://127.0.0.1:' + port + '/v1',
  };
}

async function cacheOffers(t: TestContext) {
  const { model, base } = await cacheEngine(t);
  const offer = (name: string) => `
[[offers]]
model = "local-${name}"
custom = true
reasoning = ["off"]
engine = { kind = "openai", url = "${base}", upstream_model = "${model}", context_tokens = 2048 }
`;
  const models = cases.map(
    ({ name, price }) =>
      offer(name) +
      `
[offers.price]
input_per_mtok = "1"
output_per_mtok = "2"
currency = "USDC"
${price === undefined ? '' : 'cached_input_per_mtok = "' + price + '"'}
`,
  );
  models.push(
    offer('free') + 'free = { daily_token_cap = 200000, per_buyer_cap = 5000 }',
  );
  return warmedOffers(t, parseNodeConfig(BASE + models.join('\n')));
}

void test(
  'local cache reads reach the buyer under four signed tariffs and a free offer',
  { timeout: 175_000 },
  async (t) => {
    const { offers, reads } = await cacheOffers(t);
    assert.equal(offers.length, cases.length + 1);
    const input = {
      messages: [
        {
          role: FREE_CHAT_ROLES.USER,
          content: 'blue '.repeat(256) + 'Say yes.',
        },
      ],
      maxTokens: 8,
    };
    const warm = offers[0]?.reserve();
    assert.ok(warm);
    await warm.engine.generate({ ...input, signal: t.signal });
    const { seller, buyer, terms, owner, observe } = await validatorChannel(
      t,
      '12'.repeat(32),
      '34'.repeat(32),
    );
    const channelId = buyer.snapshot().channelId;
    assert.ok(channelId);
    const now = Date.now;
    const quotes = await batchOfferFixture(terms, owner, now);
    const service = createSellerBatchSession({
      session: seller,
      terms,
      now,
      offers: () => offers,
    });
    const wire = await batchLoopback(service, terms);
    t.after(() => wire.close());
    const client = createBuyerBatchSession({
      ...wire,
      terms,
      buyer,
      meter: quotes.meter,
      now,
      unresolved: async () => false,
      verify: async ({ offer }) => {
        const selected = offers.find(
          (row) => row.offer.modelId === offer.selection.modelId,
        );
        assert.ok(selected);
        assert.equal(offer.owner, terms.owner);
        assert.deepEqual(offer.options, [CACHE_USAGE_OPTION]);
        assert.deepEqual(offer.selection, selected.selection);
        assert.deepEqual(offer.prices, listedPrices(selected.offer));
      },
      observe,
    });
    let total = 0;
    function checkBalances() {
      for (const side of [buyer, seller]) {
        const snapshot = side.snapshot();
        assert.equal(snapshot.channelId, channelId);
        assert.equal(snapshot.cumulativeAtomic, String(total));
        assert.equal(snapshot.reservedAtomic, '0');
      }
    }
    try {
      for (const [index, policy] of cases.entries()) {
        const live = offers.find(
          (row) => row.offer.modelId === 'local-' + policy.name,
        );
        assert.ok(live);
        const { model, selection, capabilities, meteringMode } = live;
        const prices = listedPrices(live.offer);
        assert.equal(prices.inputAtomicPerMtok, '1040000');
        assert.equal(prices.outputAtomicPerMtok, '2080000');
        assert.equal(
          prices.cachedInputAtomicPerMtok,
          policy.price === undefined
            ? undefined
            : String(policy.cents * 10_000),
        );
        const quote = await quotes.quote(index + 1, {
          model,
          selection,
          capabilities,
          meteringMode,
          prices,
          options: [CACHE_USAGE_OPTION],
          maxAtomic: '10000',
        });
        reads.delete(live.offer.modelId);
        const response = await client.execute(quote, input, t.signal);
        assert.ok(response.text.trim().length > 0);
        const { inputTokens, outputTokens, cachedInputTokens } = response.usage;
        const cached = reads.get(live.offer.modelId);
        assert.ok(cached !== undefined && cached > 0 && cached <= inputTokens);
        assert.equal(cachedInputTokens, cached);
        assert.ok(inputTokens > 0 && outputTokens > 0);
        const full = 104 * inputTokens + 208 * outputTokens;
        const charge = Math.ceil((full - (104 - policy.cents) * cached) / 100);
        const saved = Math.ceil(full / 100) - charge;
        if (policy.cents === 104) assert.equal(saved, 0);
        else assert.ok(saved > 0);
        total += charge;
        checkBalances();
        t.diagnostic(
          JSON.stringify({
            policy: policy.name,
            inputTokens,
            outputTokens,
            sellerReads: cached,
            buyerReads: cachedInputTokens,
            charge,
            saved,
            total,
          }),
        );
      }
    } finally {
      await client.disconnect();
      await client.settled();
    }
    const live = offers.find(
      (entry) => entry.offer.kind === OFFER_PRICING_KINDS.FREE,
    );
    assert.ok(live);
    const free = createSellerFreeOffers(() => [live], {
      owner: terms.owner,
      nodeId: terms.sellerNodeId,
      now,
      ledger: new FreeSellerLedger(now() - 1),
    });
    const prices = listedPrices(live.offer);
    assert.deepEqual(prices, {
      inputAtomicPerMtok: '0',
      outputAtomicPerMtok: '0',
    });
    const quote = await quotes.quote(cases.length + 1, {
      model: live.model,
      selection: live.selection,
      capabilities: live.capabilities,
      meteringMode: live.meteringMode,
      prices,
      options: [CACHE_USAGE_OPTION],
      maxAtomic: '0',
    });
    assert.deepEqual(quote.offer.options, [CACHE_USAGE_OPTION]);
    const request = buildFreeExecutionRequest(quote, input);
    reads.delete(live.offer.modelId);
    const answer = await matchFreeExecutionResponse(
      await free.respond(request, terms.buyerNodeId, t.signal),
      request,
    );
    assert.ok(answer.text.trim().length > 0);
    const cached = reads.get(live.offer.modelId);
    assert.ok(
      cached !== undefined && cached > 0 && cached <= answer.usage.inputTokens,
    );
    assert.equal(answer.usage.cachedInputTokens, cached);
    checkBalances();
    t.diagnostic(
      JSON.stringify({
        policy: 'free',
        inputTokens: answer.usage.inputTokens,
        outputTokens: answer.usage.outputTokens,
        sellerReads: cached,
        buyerReads: answer.usage.cachedInputTokens,
        charge: 0,
        total,
      }),
    );
    const result = await seller.close();
    assert.equal(result.channelId, channelId);
    assert.equal(result.chargedAtomic, String(total));
    assert.equal(result.refundedAtomic, String(1_000_000 - total));
    assert.deepEqual(await buyer.reconcile(observe), result);
    t.diagnostic(
      'settled ' + result.chargedAtomic + ' refund ' + result.refundedAtomic,
    );
  },
);
