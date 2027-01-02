import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

import { startBuyer } from '@gyblos/buyer/buyer-main';
import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { MAINNET, MAINNET_USDC, ROLE_FILES, rolePathIn } from '@gyblos/config';
import { SELLER_BADGES } from '@gyblos/core/constants';
import { managedBuyer } from '@gyblos/gateway/host';
import {
  DATA_RETENTION,
  P2P_ROLES,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import type { DiagnosticTiming } from '@gyblos/runtime/diagnostics';

import { writeBuyerConfig } from './buyer-config';
import { listing, managedGateway, merchantModel } from './gateway-managed';
import {
  sellerTransport,
  type ConcurrentOffer,
  type Engine,
  type LocalEngine,
  type Mode,
} from './gateway-seller-transport';
import { buyerClient } from './session-product-client';

export async function managedTransport(
  t: TestContext,
  mode: Mode,
  engine: Engine,
  local?: LocalEngine,
  concurrent?: ConcurrentOffer,
  onRequestTiming?: (value: DiagnosticTiming) => void,
) {
  const {
    model,
    meter,
    target,
    clean,
    bind,
    generationCount,
    readinessCount,
    sent,
    verifyTransport,
  } = await sellerTransport(
    t,
    mode,
    engine,
    'paid',
    undefined,
    local,
    concurrent,
  );
  const maxTokens = local?.maxOutputTokens ?? 64;
  const selector: BuyerSelectionConfig = {
    sellers: [target],
    pinnedNodeId: target.nodeId,
    session: {
      depositAtomic: '100000',
      lifetimeMs: 3600000,
      withdrawDelaySeconds: 900,
    },
    request: {
      selection: {
        modelId: model.modelId,
        variant: null,
        quantization: model.quantization,
      },
      reasoning: REASONING_LEVELS.OFF,
      lowestReasoning: null,
      network: MAINNET,
      asset: MAINNET_USDC,
      maxTokens,
      maxAtomic: local?.maxOutputTokens ? '50000' : '10000',
      priceCeilings: {
        inputAtomicPerMtok: '2000000',
        outputAtomicPerMtok: '3000000',
      },
      minimumBadge: SELLER_BADGES.DECLARED_USAGE,
      retention: [DATA_RETENTION.NONE],
    },
  };
  await writeBuyerConfig(
    rolePathIn(process.env, P2P_ROLES.BUYER, ROLE_FILES.buyerConfig),
    selector,
  );
  const buyer = await startBuyer({
    port: 0,
    onRequestTiming,
    bind,
    ...((engine === 'ollama' || local) && {
      meter: async () => meter,
    }),
  });
  clean.defer(() => buyer.close());
  const key = await buyerClient({ buyer: () => buyer }, fetch, '100000');
  const route = listing('first', target.nodeId);
  const id = 'managed-' + target.nodeId;
  const connector = managedBuyer({
    GATEWAY_ACCOUNT: id,
    GATEWAY_TOKEN: route.secret,
    GATEWAY_MANAGED_BUYER_KEY: key.delegated,
    ...(concurrent && { GATEWAY_MANAGED_CAPACITY: String(concurrent.width) }),
    GATEWAY_MANAGED_BUYER_PORT: new URL(buyer.url).port,
    GATEWAY_MANAGED_MODELS: JSON.stringify([model.modelId]),
  });
  clean.defer(connector.close);
  const gateway = await managedGateway(t, (account, cmd, data, signal) => {
    assert.equal(account.id, id);
    return connector.run(cmd, data, signal);
  });
  gateway.configure([
    {
      ...route,
      ...(concurrent && {
        transport: 'native',
        capacity: connector.nativeCapacity,
      }),
      models: [
        {
          ...merchantModel,
          model: model.modelId,
          inputAtomicPerMtok: '1000000',
          outputAtomicPerMtok: '2000000',
          maxInputTokens: local?.contextTokens ?? 2048,
          maxOutputTokens: maxTokens,
        },
      ],
    },
  ]);
  await gateway.fund();
  return {
    gateway,
    ask: key.ask,
    postBuyer: (input: Record<string, unknown>) =>
      fetch(buyer.url, {
        signal: t.signal,
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + key.delegated,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ ...input, model: model.modelId }),
      }),
    generationCount,
    readinessCount,
    sent,
    verifyTransport,
    answer: model.answer,
  };
}
