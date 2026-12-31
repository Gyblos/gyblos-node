import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBuyerBatchSession } from '@gyblos/node/batch-buyer';
import { createSellerBatchSession } from '@gyblos/node/batch-seller';
import { parseNodeConfig } from '@gyblos/node/node-config';
import type { EarningsSample } from '@gyblos/node/offer-earnings';
import { listedPrices } from '@gyblos/node/seller-offer';
import {
  liveSellerOffer,
  prepareSellerOffers,
} from '@gyblos/node/seller-offers';
import { sellerSettings } from '@gyblos/node/seller-settings';
import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';
import {
  CACHE_USAGE_OPTION,
  CONTROL_METERING_MODES,
  ENGINE_KINDS,
} from '@gyblos/protocol/constants';
import { verifyOfferV2 } from '@gyblos/protocol/offer-v2';

import { batchOfferFixture } from '../support/batch-iroh-offer';
import { batchLoopback } from '../support/batch-loopback';
import { block, end, start, text } from '../support/fake-anthropic';
import { chunk, finish, sse } from '../support/fake-openai';
import { BASE, FAKE_SECRET, offer } from '../support/node-config-fixtures';
import { validatorChannel } from './offer-validator-local';

const providers = [ENGINE_KINDS.OPENAI, ENGINE_KINDS.ANTHROPIC] as const;
type Provider = (typeof providers)[number];

const invoice = [
  {
    cache: false,
    reads: 0,
    writes: 0,
    charge: 59,
    cost: 9_000_000,
    savings: 0,
  },
  {
    cache: false,
    reads: 0,
    writes: 0,
    charge: 59,
    cost: 9_000_000,
    savings: 0,
  },
  {
    cache: true,
    reads: 0,
    writes: 1,
    charge: 59,
    cost: 9_250_000,
    savings: -250_000,
  },
  {
    cache: true,
    reads: 0,
    writes: 1,
    charge: 59,
    cost: 9_250_000,
    savings: -250_000,
  },
  {
    cache: true,
    reads: 2,
    writes: 1,
    charge: 46,
    cost: 7_750_000,
    savings: 1_250_000,
  },
] as const;
type Line = (typeof invoice)[number];
const model = (kind: Provider, cache: boolean) =>
  'hosted-' + kind + (cache ? '-on' : '-off');

function completion(kind: Provider, line: Line, extra: number) {
  const { reads, writes } = line;
  if (kind === ENGINE_KINDS.ANTHROPIC)
    return (
      start(5 - reads - writes, {
        cache_creation_input_tokens: writes,
        cache_read_input_tokens: reads,
      }) +
      block() +
      text('ok') +
      end('end_turn', 2)
    );
  return (
    chunk('ok') +
    finish() +
    sse({
      choices: [],
      usage: {
        prompt_tokens: 5,
        completion_tokens: 2,
        total_tokens: 7 + extra,
        prompt_tokens_details: {
          cached_tokens: reads,
          cache_write_tokens: writes,
        },
        completion_tokens_details: { reasoning_tokens: extra },
      },
    })
  );
}

function config(kind: Provider, cache: boolean) {
  const chat = kind === ENGINE_KINDS.OPENAI;
  return offer({
    model: model(kind, cache),
    engine: `{ kind="${kind}", url="https://provider.example.test${chat ? '/v1' : ''}", context_tokens=4096, prompt_cache=${cache}, ${chat ? 'stream_options=false, ' : ''}api_key_env="HOSTED_KEY" }`,
    pricing:
      'price = { input_per_mtok="8", cached_input_per_mtok="2", output_per_mtok="8", currency="USDC" }',
    extra:
      'custom = true\nreasoning = ["off"]\ncost = { input_per_mtok="1", output_per_mtok="2", cached_input_per_mtok="0.25", cache_write_per_mtok="1.25", target_margin_bps=0 }',
  });
}

async function providerFixture() {
  const parsed = parseNodeConfig(
    BASE +
      providers
        .flatMap((kind) => [config(kind, false), config(kind, true)])
        .join('\n'),
  );
  assert.ok(parsed.ok);
  const environment = { HOSTED_KEY: FAKE_SECRET };
  const settings = sellerSettings(parsed.config, environment, {
    paidSelling: true,
  });
  const samples: { name: string; sample?: EarningsSample }[] = [];
  const inputs: unknown[] = [];
  let stream: string | undefined;
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    if (!init?.body)
      return Response.json({
        data: providers.flatMap((kind) =>
          [false, true].map((active) => ({ id: model(kind, active) })),
        ),
      });
    assert.ok(stream);
    inputs.push(JSON.parse(String(init.body)));
    const reply = new Response(stream, {
      headers: { 'content-type': 'text/event-stream' },
    });
    stream = undefined;
    return reply;
  };
  const options = {
    environment,
    fetch,
    record: async () => undefined,
    snapshot: async () => {
      throw Error('unexpected local probe');
    },
    earnings: {
      record: (name: string, sample?: EarningsSample) =>
        samples.push({ name, sample }),
    },
  };
  const { ready } = await prepareSellerOffers(settings, options);
  assert.equal(ready.length, 4);
  const offers = await Promise.all(
    ready.map((item) => liveSellerOffer(item, options)),
  );
  return {
    samples,
    inputs,
    offers,
    next(response: string) {
      assert.equal(stream, undefined);
      stream = response;
    },
  };
}

function controls(
  sent: unknown,
  kind: Provider,
  line: Line,
  expected?: string,
) {
  assert.ok(sent && typeof sent === 'object' && 'model' in sent);
  assert.equal(sent.model, model(kind, line.cache));
  assert.equal(Object.hasOwn(sent, 'stream_options'), false);
  assert.equal(
    Object.hasOwn(sent, 'prompt_cache_key'),
    line.cache && kind === ENGINE_KINDS.OPENAI,
  );
  assert.equal(
    Object.hasOwn(sent, 'cache_control'),
    line.cache && kind === ENGINE_KINDS.ANTHROPIC,
  );
  if ('prompt_cache_key' in sent) {
    assert.ok(expected && sent.prompt_cache_key === expected);
  }
  if ('cache_control' in sent)
    assert.deepEqual(sent.cache_control, { type: 'ephemeral' });
}

void test(
  'Mistral-compatible and Anthropic streams reconcile private cost estimates, signed approvals and the final local transfer',
  { timeout: 180_000 },
  async (t) => {
    const { buyer, seller, terms, owner, observe } = await validatorChannel(
      t,
      '12'.repeat(32),
      '34'.repeat(32),
    );
    const host = await providerFixture();
    const quotes = await batchOfferFixture(terms, owner, Date.now);
    const service = createSellerBatchSession({
      session: seller,
      terms,
      now: Date.now,
      offers: () => host.offers,
    });
    const approvals: {
      id: string;
      charge: string;
      cumulative: string;
      approved: string;
    }[] = [];
    const wire = await batchLoopback(
      {
        async exchange(...args) {
          const result = await service.exchange(...args);
          const [request] = args;
          if (request.method === BATCH_METHODS.APPROVE) {
            const { bill, voucher } = request.params;
            approvals.push({
              id: bill.requestId,
              charge: bill.chargedAtomic,
              cumulative: bill.cumulativeAtomic,
              approved: voucher.maxClaimableAmount,
            });
          }
          return result;
        },
      },
      terms,
    );
    t.after(() => wire.close());
    const client = createBuyerBatchSession({
      ...wire,
      terms,
      buyer,
      meter: quotes.meter,
      now: Date.now,
      observe,
      unresolved: async () => false,
      verify: async (signed) => {
        const checked = await verifyOfferV2(signed, {
          owner: terms.owner,
          nodeId: terms.sellerNodeId,
          now: Date.now(),
        });
        assert.deepEqual(checked.prices, {
          inputAtomicPerMtok: '8320000',
          cachedInputAtomicPerMtok: '2080000',
          outputAtomicPerMtok: '8320000',
        });
        assert.deepEqual(checked.options, [CACHE_USAGE_OPTION]);
        assert.equal(checked.meteringMode, CONTROL_METERING_MODES.DECLARED);
      },
    });
    const channelId = buyer.snapshot().channelId;
    assert.ok(channelId);
    let operation = 0;
    let approved = 0;
    let revenue = 0;
    let costs = 0;
    try {
      for (const kind of providers) {
        for (const line of invoice) {
          const name = model(kind, line.cache);
          const live = host.offers.find((row) => row.offer.modelId === name);
          assert.ok(live);
          const {
            model: description,
            selection,
            capabilities,
            meteringMode,
          } = live;
          const quote = await quotes.quote(++operation, {
            model: description,
            selection,
            capabilities,
            meteringMode,
            prices: listedPrices(live.offer, terms.protocolFeeBps),
            options: [CACHE_USAGE_OPTION],
            maxAtomic: '10000',
          });
          const extra = Number(kind === ENGINE_KINDS.OPENAI && line.reads > 0);
          host.next(completion(kind, line, extra));
          const result = await client.execute(quote, quotes.input, t.signal);
          assert.deepEqual(result.usage, {
            inputTokens: 5,
            outputTokens: 2,
            cachedInputTokens: line.reads,
          });
          assert.equal(host.inputs.length, 1);
          controls(
            host.inputs.shift(),
            kind,
            line,
            live.upstream?.cacheKey?.(terms.buyerNodeId),
          );
          const before = Math.floor((approved * 9616) / 10_000);
          approved += line.charge;
          const after = Math.floor((approved * 9616) / 10_000);
          assert.deepEqual(approvals.splice(0), [
            {
              id: quote.offer.requestId,
              charge: String(line.charge),
              cumulative: String(approved),
              approved: String(approved),
            },
          ]);
          for (const peer of [buyer, seller]) {
            const current = peer.snapshot();
            assert.equal(current.channelId, channelId);
            assert.equal(current.cumulativeAtomic, String(approved));
            assert.equal(current.reservedAtomic, '0');
          }
          const cost = line.cost + extra * 2_000_000;
          costs += cost;
          const net = after - before;
          revenue += net;
          assert.deepEqual(host.samples.splice(0), [
            {
              name,
              sample: {
                costPicoUsd: String(cost),
                savingsPicoUsd: String(line.savings),
                revenuePicoUsd: String(net * 1_000_000),
              },
            },
          ]);
        }
      }
    } finally {
      await client.disconnect();
      await client.settled();
    }
    assert.equal(operation, 10);
    assert.equal(approved, 564);
    assert.equal(revenue, 542);
    assert.equal(approved - revenue - Math.floor((approved * 384) / 10_000), 1);
    assert.equal(costs, 90_500_000);
    const settled = await seller.close();
    assert.equal(settled.channelId, channelId);
    assert.equal(settled.chargedAtomic, '564');
    assert.equal(settled.refundedAtomic, '999436');
    assert.deepEqual(await buyer.reconcile(observe), settled);
    t.diagnostic(
      JSON.stringify({
        operation,
        approved,
        revenue,
        costPicoUsd: costs,
        refund: settled.refundedAtomic,
      }),
    );
  },
);
