import assert from 'node:assert/strict';
import { test } from 'node:test';

import { quoteModel } from '@gyblos/node/control-offers';
import { parseNodeConfig } from '@gyblos/node/node-config';
import type {
  EarningsRecorder,
  EarningsSample,
} from '@gyblos/node/offer-earnings';
import {
  liveSellerOffer,
  prepareSellerOffers,
} from '@gyblos/node/seller-offers';
import { sellerSettings } from '@gyblos/node/seller-settings';
import {
  CACHE_USAGE_OPTION,
  ENGINE_DONE_REASONS,
  ENGINE_KINDS,
  type EngineKind,
} from '@gyblos/protocol/constants';

import { batchPrepareFixture } from './support/batch-prepare';
import { block, end, start, text } from './support/fake-anthropic';
import { chunk, finish, sse } from './support/fake-openai';
import { BASE, FAKE_SECRET, offer } from './support/node-config-fixtures';
import { welcomeFixture } from './support/welcome-spending';

const baseCosts = 'input_per_mtok="1", output_per_mtok="2"';
const cacheCosts =
  baseCosts + ', cached_input_per_mtok="0.25", cache_write_per_mtok="1.25"';

async function hosted(
  earnings: EarningsRecorder,
  kind: EngineKind = ENGINE_KINDS.OPENAI,
  send?: (body: unknown) => string,
  cost = cacheCosts + ', target_margin_bps=0',
) {
  const file = parseNodeConfig(
    BASE +
      offer({
        model: 'hosted-sample',
        engine: `{ kind="${kind}", url="https://example.com${kind === ENGINE_KINDS.OPENAI ? '/v1' : ''}", context_tokens=4096, prompt_cache=true, ${kind === ENGINE_KINDS.OPENAI ? 'stream_options=false, ' : ''}api_key_env="HOSTED_KEY" }`,
        extra: `custom = true\nreasoning = ["off"]\ncost = { ${cost} }`,
      }),
  );
  assert.ok(file.ok);
  const environment = { HOSTED_KEY: FAKE_SECRET };
  const settings = sellerSettings(file.config, environment, {
    paidSelling: true,
  });
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    if (!init?.body) return Response.json({ data: [{ id: 'hosted-sample' }] });
    assert.ok(send);
    return new Response(send(JSON.parse(String(init.body))), {
      headers: { 'content-type': 'text/event-stream' },
    });
  };
  const options = {
    earnings,
    record: async () => undefined,
    snapshot: async () => {
      throw Error('unexpected local probe');
    },
    fetch,
    environment,
  };
  const { ready } = await prepareSellerOffers(settings, options);
  return liveSellerOffer(ready[0]!, options);
}

void test('two sellers can estimate different costs for the same model, price and usage', async () => {
  const seller = async (cost: string) => {
    const samples: (EarningsSample | undefined)[] = [];
    const live = await hosted(
      { record: (_model, sample) => samples.push(sample) },
      ENGINE_KINDS.OPENAI,
      undefined,
      cost,
    );
    return { live, samples };
  };
  const a = await seller(baseCosts);
  const b = await seller(cacheCosts);
  assert.deepEqual(a.live.offer, b.live.offer);
  for (const { live } of [a, b]) {
    assert.ok(live.upstream?.record);
    live.upstream.record(
      {
        inputTokens: 5,
        cachedInputTokens: 2,
        cacheWriteInputTokens: 1,
        outputTokens: 2,
        totalDurationNs: 0,
        loadDurationNs: 0,
        inputDurationNs: 0,
        outputDurationNs: 0,
      },
      8n,
    );
  }
  assert.deepEqual(a.samples, [
    { costPicoUsd: '9000000', savingsPicoUsd: '0', revenuePicoUsd: '8000000' },
  ]);
  assert.deepEqual(b.samples, [
    {
      costPicoUsd: '7750000',
      savingsPicoUsd: '1250000',
      revenuePicoUsd: '8000000',
    },
  ]);
});

void test('model pricing floors stay private and cache keys isolate peers and live offers', async () => {
  const recorder = { record: () => {} };
  const a = await hosted(recorder);
  const b = await hosted(recorder);
  assert.deepEqual(quoteModel(a).minimumPrices, {
    inputAtomicPerMtok: '1300000',
    outputAtomicPerMtok: '2080000',
    cachedInputAtomicPerMtok: '260000',
  });
  assert.deepEqual(quoteModel(a, 0).minimumPrices, {
    inputAtomicPerMtok: '1250000',
    outputAtomicPerMtok: '2000000',
    cachedInputAtomicPerMtok: '250000',
  });
  assert.doesNotMatch(
    JSON.stringify(a.offer),
    /targetMargin|minimumPrices|cacheWrite|promptCache/,
  );
  const peer = 'ab'.repeat(32);
  const key = a.upstream?.cacheKey?.(peer);
  assert.match(key ?? '', /^[a-f0-9]{64}$/);
  assert.notEqual(key, peer);
  assert.equal(key, a.upstream?.cacheKey?.(peer));
  assert.notEqual(key, a.upstream?.cacheKey?.('ef'.repeat(32)));
  assert.notEqual(key, b.upstream?.cacheKey?.(peer));
});

void test('paid earnings use actual engine usage and the change in the seller share while keeping provider writes out of the buyer response', async (t) => {
  const rig = await batchPrepareFixture();
  t.after(rig.close);
  const samples: (EarningsSample | undefined)[] = [];
  const live = await hosted({
    record: (model, sample) => {
      assert.equal(model, 'hosted-sample');
      samples.push(sample);
    },
  });
  rig.offers.live.upstream = live.upstream;
  const keys: (string | undefined)[] = [];
  rig.offers.generate(async (input) => {
    keys.push(input.promptCacheKey);
    input.onCachedInput?.(1);
    return {
      text: 'ok!',
      finishReason: ENGINE_DONE_REASONS.STOP,
      usage: {
        inputTokens: 2,
        outputTokens: 3,
        additionalOutputTokens: 2,
        cacheWriteInputTokens: 1,
        totalDurationNs: 0,
        loadDurationNs: 0,
        inputDurationNs: 0,
        outputDurationNs: 0,
      },
    };
  });
  const prices = {
    inputAtomicPerMtok: '8000000',
    cachedInputAtomicPerMtok: '2000000',
    outputAtomicPerMtok: '8000000',
  };
  for (const id of [1, 2]) {
    const result = await rig.buyer.execute(
      await rig.offers.quote(id, { prices, options: [CACHE_USAGE_OPTION] }),
      rig.offers.input,
    );
    assert.deepEqual(result.usage, {
      inputTokens: 2,
      outputTokens: 3,
      cachedInputTokens: 1,
    });
  }
  assert.equal(rig.session.snapshot().cumulativeAtomic, '68');
  assert.deepEqual(
    samples,
    ['32000000', '33000000'].map((revenuePicoUsd) => ({
      costPicoUsd: '11500000',
      savingsPicoUsd: '500000',
      revenuePicoUsd,
    })),
  );
  assert.match(keys[0] ?? '', /^[0-9a-f]{64}$/);
  assert.equal(keys[0], keys[1]);
});

void test('welcome reports private upstream cost and no cash revenue even though buyer credit is consumed', async () => {
  const samples: (EarningsSample | undefined)[] = [];
  const f = await welcomeFixture();
  f.live.upstream = (
    await hosted({ record: (_model, sample) => samples.push(sample) })
  ).upstream;
  const reply = await f
    .serve()
    .respond(f.request, f.peer, new AbortController().signal);
  assert.equal(reply.result?.text, 'answer');
  assert.deepEqual(samples, [
    { costPicoUsd: '3000000', revenuePicoUsd: '0', savingsPicoUsd: '0' },
  ]);
});

void test('broken earnings storage cannot interrupt the seller or change the amount charged', async (t) => {
  const rig = await batchPrepareFixture();
  t.after(rig.close);
  let calls = 0;
  rig.offers.live.upstream = (
    await hosted({
      record: () => {
        calls++;
        throw Error('local failure');
      },
    })
  ).upstream;
  const result = await rig.buyer.execute(
    await rig.offers.quote(1),
    rig.offers.input,
  );
  assert.ok(result.text);
  assert.equal(calls, 1);
  assert.equal(rig.session.snapshot().reservedAtomic, '0');
});

for (const kind of [ENGINE_KINDS.ANTHROPIC, ENGINE_KINDS.OPENAI]) {
  void test(
    'hosted model config reaches ' +
      kind +
      ' on a welcome request without exposing provider costs',
    async (t) => {
      const samples: (EarningsSample | undefined)[] = [];
      const f = await welcomeFixture(false, false, false, undefined, {
        price: '250000',
      });
      t.after(() => f.credit.sqlite.raw.close());
      let sent: unknown;
      const live = await hosted(
        { record: (_model, sample) => samples.push(sample) },
        kind,
        (body) => {
          sent = body;
          if (kind === ENGINE_KINDS.ANTHROPIC)
            return (
              start(2, {
                cache_creation_input_tokens: 1,
                cache_read_input_tokens: 2,
              }) +
              block() +
              text('answer') +
              end('end_turn', 2)
            );
          return (
            chunk('answer') +
            finish() +
            sse({
              choices: [],
              usage: {
                prompt_tokens: 5,
                completion_tokens: 2,
                prompt_tokens_details: {
                  cached_tokens: 2,
                  cache_write_tokens: 1,
                },
              },
            })
          );
        },
      );
      f.live.upstream = live.upstream;
      f.live.engine = live.engine;
      const reply = await f
        .serve()
        .respond(f.request, f.peer, new AbortController().signal);
      assert.equal(reply.result?.text, 'answer', reply.error?.code);
      assert.equal(reply.result?.usage.cachedInputTokens, 2);
      assert.doesNotMatch(
        JSON.stringify(reply),
        /cacheWrite|cache_control|prompt_cache_key|PicoUsd/,
      );
      assert.ok(sent && typeof sent === 'object');
      if (kind === ENGINE_KINDS.ANTHROPIC) {
        assert.ok('cache_control' in sent);
        assert.deepEqual(sent.cache_control, { type: 'ephemeral' });
      } else {
        assert.ok('prompt_cache_key' in sent);
        assert.equal(Object.hasOwn(sent, 'stream_options'), false);
        assert.equal(sent.prompt_cache_key, live.upstream?.cacheKey?.(f.peer));
      }
      assert.deepEqual(samples, [
        {
          costPicoUsd: '7750000',
          revenuePicoUsd: '0',
          savingsPicoUsd: '1250000',
        },
      ]);
    },
  );
}
void test('an upstream failure with no report is missing and cannot create model revenue', async (t) => {
  const rig = await batchPrepareFixture();
  t.after(rig.close);
  const samples: (EarningsSample | undefined)[] = [];
  rig.offers.live.upstream = (
    await hosted({ record: (_model, sample) => samples.push(sample) })
  ).upstream;
  rig.offers.generate(async () => {
    throw Error('synthetic missing usage');
  });
  await assert.rejects(
    rig.buyer.execute(await rig.offers.quote(1), rig.offers.input),
  );
  assert.deepEqual(samples, [undefined]);
  assert.equal(rig.session.snapshot().cumulativeAtomic, '0');
});
