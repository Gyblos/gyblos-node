import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DeclinedChannelRequest } from '@gyblos/node/batch-buyer';
import { quoteModel } from '@gyblos/node/control-offers';
import { observeControlReadiness } from '@gyblos/node/control-readiness';
import { createSellerEngine } from '@gyblos/node/engine-registry';
import { recountedMeter } from '@gyblos/node/free-meter';
import { parseNodeConfig } from '@gyblos/node/node-config';
import { readingSpeedEngine } from '@gyblos/node/reading-speed';
import { sellerSettings } from '@gyblos/node/seller-settings';
import {
  ENGINE_ERROR_CODES,
  FREE_EXECUTION_CODES,
  REQUEST_OPTIONS,
} from '@gyblos/protocol/constants';
import { EngineError, type Engine } from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import type { RequestOptions } from '@gyblos/protocol/request-options';

import { blockProduct, blockTestMeter } from './support/batch-block-product';
import { freeSellerFixture, freeSellerSignal } from './support/free-seller';
import { BASE, offer } from './support/node-config-fixtures';
import { fakeLiveOffer } from './support/seller-offers';
import { ONE, TOOLS } from './support/two-call-stream';

const NAME = REQUEST_OPTIONS.PARALLEL_TOOL_CALLS;
const ASKED = [NAME, REQUEST_OPTIONS.SEED];
const ENGINES = {
  ollama: '{ kind = "ollama", url = "http://127.0.0.1:11434" }',
  openai:
    '{ kind = "openai", url = "https://api.example.com/v1", context_tokens = 131072 }',
  anthropic:
    '{ kind = "anthropic", url = "https://api.example.com", api_key_env = "UPSTREAM_API_KEY", context_tokens = 200000 }',
} as const;
type Kind = keyof typeof ENGINES;
const ENVIRONMENT = { UPSTREAM_API_KEY: 'synthetic' };

const parsed = (kind: Kind, options?: string) =>
  parseNodeConfig(
    BASE +
      offer({
        model: 'qwen3:0.6b',
        engine: ENGINES[kind],
        pricing: 'free = { daily_token_cap = 200000, per_buyer_cap = 5000 }',
        extra: options === undefined ? '' : `options = ${options}`,
      }),
  );
function configured(kind: Kind, options?: string) {
  const result = parsed(kind, options);
  assert.ok(result.ok, JSON.stringify(result));
  return sellerSettings(result.config, ENVIRONMENT).offers[0]!;
}

void test('every offer announces one tool call at a time, whatever its engine and its own list', () => {
  for (const kind of ['ollama', 'openai', 'anthropic'] as const)
    for (const options of [undefined, '[]', '["temperature"]']) {
      const listing = configured(kind, options).offer;
      assert.equal(listing.options?.includes(NAME) ?? false, false);
      const { live } = fakeLiveOffer(0, 1_000);
      assert.deepEqual(quoteModel({ ...live, offer: listing }).options, [
        ...(listing.options ?? []),
        NAME,
      ]);
    }
});

void test('an owner lists the field only for an engine kind whose API has it', () => {
  for (const kind of ['openai', 'anthropic'] as const) {
    const { offer: listing } = configured(kind, `["${NAME}"]`);
    assert.deepEqual(listing.options, [NAME]);
    const { live } = fakeLiveOffer(0, 1_000);
    assert.deepEqual(quoteModel({ ...live, offer: listing }).options, [NAME]);
  }
  const refused = parsed('ollama', `["seed", "${NAME}"]`);
  assert.deepEqual(refused.ok ? [] : refused.issues, [
    { code: 'INVALID_VALUE', path: 'offers[0].options[1]' },
  ]);
});

void test('the engine sends the field upstream only when its owner lists it', () => {
  const sends = (kind: Kind, options?: string) =>
    createSellerEngine(configured(kind, options).engine, {
      fetch,
      environment: ENVIRONMENT,
    }).engine.sendsOneToolCall?.() ?? false;
  for (const kind of ['openai', 'anthropic'] as const) {
    assert.equal(sends(kind), false);
    assert.equal(sends(kind, '["temperature"]'), false);
    assert.equal(sends(kind, `["${NAME}"]`), true);
  }
  assert.equal(sends('ollama'), false);
});

const refusing = (sends: boolean): Engine => ({
  describe: async () => ({ name: 'synthetic', contextTokens: 2048 }),
  capabilities: () => ({
    reportsUsage: true,
    logprobs: false,
    cancellable: true,
    recountable: false,
    modelIdentity: 'name-only',
  }),
  supportsTools: () => true,
  sendsOneToolCall: () => sends,
  generate: async () => {
    throw new EngineError(ENGINE_ERROR_CODES.REJECTED);
  },
});
const CASES = [
  ['sent', true, ONE, TOOLS, true],
  ['not sent', false, ONE, TOOLS, false],
  ['sent only with tools', true, ONE, undefined, false],
  ['not sent, beside another option', false, { ...ONE, seed: 7 }, TOOLS, true],
] as const satisfies readonly (readonly [
  string,
  boolean,
  RequestOptions,
  typeof TOOLS | undefined,
  boolean,
])[];

for (const [name, sends, options, tools, refused] of CASES) {
  const asked = { options, ...(tools ? { tools } : {}) };

  void test(`a paid engine refusal is ${refused ? 'an option refusal' : 'an engine failure'} when the field is ${name}`, async (t) => {
    const meter = { ...blockTestMeter, output: (text: string) => text.length };
    const f = await blockProduct({ blocks: false, meter });
    t.after(f.close);
    f.offers.live.meter = recountedMeter(meter);
    f.offers.live.offer = { ...f.offers.live.offer, options: ASKED };
    Object.assign(f.offers.live.engine, refusing(sends), {
      capabilities: f.offers.live.engine.capabilities,
    });
    const failure: unknown = await f.buyer
      .execute(await f.offers.quote(1, { options: ASKED }), {
        ...f.offers.input,
        ...asked,
      })
      .catch((error: unknown) => error);
    assert.ok(failure instanceof DeclinedChannelRequest);
    assert.equal(
      failure.code,
      refused ? PAID_EXECUTION_CODES.UNSUPPORTED : PAID_EXECUTION_CODES.ENGINE,
    );
    await f.buyer.settled();
    assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '0');
    assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
  });

  void test(`a free engine refusal is told the same way when the field is ${name}`, async () => {
    const f = await freeSellerFixture(undefined, { tools: true });
    const { params } = f.source.request;
    params.options = ASKED;
    f.source.context.models = f.source.context.models.map((model) => ({
      ...model,
      options: ASKED,
    }));
    f.options.offer.options = ASKED;
    f.options.engine = refusing(sends);
    const request = await f.request(1);
    const { error } = await f.service.respond(
      { ...request, input: { ...request.input, ...asked } },
      params.buyerNodeId,
      freeSellerSignal(),
    );
    assert.equal(
      error?.code,
      refused
        ? FREE_EXECUTION_CODES.UNSUPPORTED
        : FREE_EXECUTION_CODES.SELLER_CANNOT_CONTINUE,
    );
  });

  void test(`an offer ${refused ? 'stays ready' : 'is in doubt'} after its engine refuses a field that was ${name}`, async () => {
    const observed = observeControlReadiness(
      readingSpeedEngine(refusing(sends)).engine,
      2_000,
      () => 1_000,
    );
    assert.equal(observed.engine.sendsOneToolCall?.(), sends);
    const held = observed.reserve()!;
    assert.equal(held.engine.sendsOneToolCall?.(), sends);
    await assert.rejects(
      held.engine.generate({ prompt: 'x', maxTokens: 1, ...asked }),
      { code: ENGINE_ERROR_CODES.REJECTED },
    );
    assert.equal(observed.readiness().validUntil > 1_000, refused);
  });
}
