import assert from 'node:assert/strict';
import test from 'node:test';

import { chatApi, defaultChatApi } from '@gyblos/buyer/chat-api';
import { listingFromChoice } from '@gyblos/buyer/listing-record';
import { promoNotice } from '@gyblos/buyer/promo-notice';
import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import { buildBuyerInit } from '@gyblos/node/buyer-init';
import { parseBuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import {
  CACHE_USAGE_OPTION,
  ENGINE_DONE_REASONS,
} from '@gyblos/protocol/constants';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';

import { answers, owner, sellerNodeId } from './support/buyer-init';
import { selectionFixture } from './support/buyer-selection';
import { ask, fixture, price } from './support/gateway-managed-buyer';

const plan = buildBuyerInit(answers());
const selection = plan.request.selection;
const regular = {
  inputAtomicPerMtok: '1000000',
  outputAtomicPerMtok: '2000000',
};
const cached = { ...regular, cachedInputAtomicPerMtok: '0' };
const confirmed = {
  owner,
  nodeId: sellerNodeId,
  modelId: selection.modelId,
  ...regular,
};
const privateRates = { ...confirmed, ...cached };

void test('confirming a seller records only the two public prices', () => {
  const choice = {
    ...privateRates,
    ...selection,
    contextTokens: 4096,
    expiresAt: 500,
  };
  assert.deepEqual(listingFromChoice(choice), confirmed);
  assert.throws(() => parseBuyerSellerChoice(choice, 100));
  assert.throws(() =>
    parseBuyerSelectionConfig({ ...plan, confirmedListings: [privateRates] }),
  );
});

void test('buyer TOML keeps the cache ceiling separate from confirmed listings', () => {
  const request = { ...plan.request, priceCeilings: cached };
  const base = { ...plan, request };
  const text = serializeBuyerConfigDocument({
    ...base,
    confirmedListings: [privateRates],
  });
  assert.equal(text.match(/cached_input_usdc_per_mtok/g)?.length, 1);
  assert.deepEqual(parseBuyerConfigToml(text), {
    ...base,
    confirmedListings: [confirmed],
  });
});

void test('a private cache discount alone cannot confirm that a promo lowered the price', () => {
  const winner = {
    nodeId: sellerNodeId,
    listedPrices: regular,
    promoAccepted: true,
    quote: {
      offer: {
        owner,
        selection,
        model: { contextTokens: 4096 },
        prices: cached,
      },
    },
  };
  assert.equal(promoNotice(winner), undefined);
});

void test('a paid buyer negotiates a signed session window alongside its private zero cache ceiling', async (t) => {
  const seller = await selectionFixture(
    false,
    (context) => ({
      ...context,
      blockWindow: 3,
      models: context.models.map((model) => ({
        ...model,
        cacheUsage: true,
        cachedInputAtomicPerMtok: '0',
      })),
    }),
    undefined,
    regular,
  );
  t.after(() => seller.wire.close());
  const { offer } = await seller.client.requestOffer({
    ...seller.request.params,
    priceCeilings: cached,
  });
  assert.deepEqual(offer.options, [
    CACHE_USAGE_OPTION,
    SESSION_BLOCKS.windowOption,
  ]);
  assert.equal(offer.blockWindow, 3);
  assert.deepEqual(offer.prices, cached);
});

void test('managed buyers reject invalid cache caps and drift before reserving a key', async (t) => {
  const { url, headers, accepted, changed } = await fixture(t);
  const header = 'gyblos-managed-cached-input-per-mtok';
  for (const value of ['104001', '-1', '00']) {
    assert.ok(
      !(await fetch(url, { headers: { ...headers, [header]: value } })).ok,
    );
  }
  const bound = { ...headers, [header]: '0' };
  const preflight = await fetch(url, { headers: bound });
  const tag = preflight.headers.get('etag');
  assert.ok(tag);
  const send = (rates: Record<string, string> = bound) =>
    fetch(url, {
      method: 'POST',
      headers: {
        ...rates,
        'if-match': tag,
        'content-type': 'application/json',
      },
      body: JSON.stringify(ask().chat),
    });
  assert.ok(!(await send()).ok);
  assert.deepEqual(accepted, []);
  changed.options = [CACHE_USAGE_OPTION];
  changed.prices = { ...price, cachedInputAtomicPerMtok: '0' };
  assert.ok(!(await send(headers)).ok);
  assert.ok(!(await send({ ...headers, [header]: '1' })).ok);
  assert.deepEqual(accepted, []);
  assert.equal((await send()).status, 200);
});

void test('chat JSON, terminal SSE and Responses relay cached input once inside total input', () => {
  const messages = chatApi('/v1/messages');
  assert.ok(messages);
  const responses = chatApi('/v1/responses');
  assert.ok(responses);
  for (const cachedInputTokens of [0, 5]) {
    const result = {
      text: 'done',
      finishReason: ENGINE_DONE_REASONS.STOP,
      usage: { inputTokens: 7, outputTokens: 2, cachedInputTokens },
    };
    assert.partialDeepStrictEqual(messages.completion('model', result), {
      usage: {
        input_tokens: 7 - cachedInputTokens,
        cache_read_input_tokens: cachedInputTokens,
        output_tokens: 2,
      },
    });
    assert.partialDeepStrictEqual(defaultChatApi.completion('model', result), {
      usage: {
        prompt_tokens: 7,
        prompt_tokens_details: { cached_tokens: cachedInputTokens },
        total_tokens: 9,
      },
    });
    assert.partialDeepStrictEqual(responses.completion('model', result), {
      usage: {
        input_tokens: 7,
        input_tokens_details: { cached_tokens: cachedInputTokens },
        total_tokens: 9,
      },
    });
    const event = defaultChatApi.stream('model', false).close(result);
    assert.ok(
      event.includes(
        '"prompt_tokens_details":{"cached_tokens":' + cachedInputTokens + '}',
      ),
    );
    assert.match(event, /"total_tokens":9/);
  }
});
