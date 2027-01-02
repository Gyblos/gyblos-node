import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';

import { reserveApiKey } from '@gyblos/buyer/api-key-execution';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { approvedPayment } from '@gyblos/buyer/paid-stop';
import {
  DEVNET,
  DEVNET_USDC,
  MAINNET,
  MAINNET_USDC,
} from '@gyblos/config/network';
import { createControlQuote } from '@gyblos/core/control-quotes';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import {
  ENGINE_DONE_REASONS,
  OFFER_PRICING_KINDS,
} from '@gyblos/protocol/constants';
import type { InferenceOfferV2 } from '@gyblos/protocol/control-types';

import { OPERATOR_TOKEN } from './buyer-http-auth';
import { controlFixture } from './control-fixture';

export const seller = 'a'.repeat(64);
export const price = {
  inputAtomicPerMtok: '104000',
  outputAtomicPerMtok: '208000',
};
const model = 'synthetic';
export const route = '/v1/gyblos/managed-chat';
export function ask() {
  return {
    requestId: randomUUID(),
    seller,
    maxAtomic: '100',
    prices: price,
    chat: {
      model,
      messages: [{ role: 'user', content: 'private-synthetic-canary' }],
      max_tokens: 8,
    },
  };
}
export function options() {
  return {
    GATEWAY_ACCOUNT: 'managed-' + seller,
    GATEWAY_TOKEN: randomBytes(32).toString('hex'),
    GATEWAY_ORIGIN: 'https://gateway.example',
    GATEWAY_MANAGED_BUYER_PORT: '4031',
    GATEWAY_MANAGED_BUYER_KEY: 'gyb_' + randomBytes(32).toString('base64url'),
    GATEWAY_MANAGED_MODELS: JSON.stringify([model]),
  };
}
export function binding(request = ask()) {
  return {
    'gyblos-managed-seller': request.seller,
    'gyblos-managed-model': request.chat.model,
    'gyblos-managed-max-atomic': request.maxAtomic,
    'gyblos-managed-input-per-mtok': request.prices.inputAtomicPerMtok,
    'gyblos-managed-output-per-mtok': request.prices.outputAtomicPerMtok,
    'x-request-id': request.requestId,
  };
}
export async function fixture(
  t: TestContext,
  pinnedNodeId: string | undefined = seller,
  devnet = false,
  finishing?: Promise<void>,
) {
  const scope = {
    network: devnet ? DEVNET : MAINNET,
    mint: devnet ? DEVNET_USDC : MAINNET_USDC,
    payer: '1'.repeat(32),
  };
  const writes: string[] = [];
  const keys = await createBuyerApiKeys({
    files: {
      read: async () => undefined,
      write: async (saved) => {
        writes.push(saved);
      },
    },
    scope,
  });
  t.after(() => keys.close());
  const key = await keys.create('synthetic', '200');
  const source = await controlFixture(false);
  const quote = await createControlQuote(
    {
      ...source.request,
      params: { ...source.request.params, maxAtomic: '100' },
    },
    source.context,
    source.ownerSigner,
  );
  const selection = { modelId: model, variant: null, quantization: null };
  const changed: Partial<InferenceOfferV2> = {};
  const accepted: string[] = [];
  const limits: string[] = [];
  const run: Parameters<typeof startFreeBuyerHttp>[0] = async (
    _input,
    signal,
    _emit,
    _route,
    permission,
  ) => {
    assert.ok(permission);
    limits.push(permission.ceiling('9999'), permission.left());
    await reserveApiKey(
      permission,
      {
        ...quote,
        offer: {
          ...quote.offer,
          selection,
          prices: price,
          nodeId: seller,
          network: MAINNET,
          mint: MAINNET_USDC,
          ...changed,
        },
      },
      signal,
    );
    accepted.push(permission.keyId);
    return {
      text: 'synthetic response',
      finishReason: ENGINE_DONE_REASONS.STOP,
      usage: { inputTokens: 3, outputTokens: 2 },
      execution: OFFER_PRICING_KINDS.PAID,
      payment: approvedPayment('100', {
        approvedAtomic: '1',
        cumulativeAtomic: String(accepted.length),
        depositAtomic: '1000',
      }),
    };
  };
  const settings = {
    selection,
    maxTokens: 64,
    paidAnswers: true,
    pinnedNodeId,
  };
  const server = await startFreeBuyerHttp(run, settings, {
    port: 0,
    token: OPERATOR_TOKEN,
    apiKeys: keys,
    desktopPolicy: {
      ...scope,
      maxAtomic: '500',
      depositAtomic: '1000',
      lifetimeMs: 600000,
    },
    stream: async (input, signal, emit, routed, permission) => {
      const result = await run(input, signal, undefined, routed, permission);
      await emit(result.text);
      if (finishing) {
        await finishing;
        signal.throwIfAborted();
      }
      return result;
    },
  });
  t.after(() => server.close());
  const settingsHost = {
    ...options(),
    GATEWAY_MANAGED_BUYER_PORT: new URL(server.url).port,
    GATEWAY_MANAGED_BUYER_KEY: key.secret,
  };
  const url = new URL(route, server.url);
  const headers = { authorization: 'Bearer ' + key.secret, ...binding() };
  return {
    settingsHost,
    url,
    headers,
    changed,
    keys,
    key,
    accepted,
    limits,
    writes,
  };
}
