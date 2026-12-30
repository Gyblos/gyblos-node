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

import { writeBuyerConfig } from './buyer-config';
import { listing, managedGateway, merchantModel } from './gateway-managed';
import {
  sellerTransport,
  type Engine,
  type LocalEngine,
  type Mode,
} from './gateway-seller-transport';
import { paidAcceptanceMeter } from './paid-acceptance-engine';
import { buyerClient } from './session-product-client';

export async function managedTransport(
  t: TestContext,
  mode: Mode,
  engine: Engine,
  local?: LocalEngine,
) {
  const { model, target, clean, bind, generationCount, sent, verifyTransport } =
    await sellerTransport(t, mode, engine, 'paid', undefined, local);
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
      maxTokens: 64,
      maxAtomic: '10000',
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
    bind,
    ...((engine === 'ollama' || local) && {
      meter: async () => local?.buyerMeter ?? paidAcceptanceMeter,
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
      models: [
        {
          ...merchantModel,
          model: model.modelId,
          inputAtomicPerMtok: '1000000',
          outputAtomicPerMtok: '2000000',
          maxInputTokens: 2048,
          maxOutputTokens: 64,
        },
      ],
    },
  ]);
  await gateway.fund();
  return {
    gateway,
    generationCount,
    sent,
    verifyTransport,
    answer: model.answer,
  };
}
