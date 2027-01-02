import assert from 'node:assert/strict';

import { address } from '@solana/kit';

import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { createDiscoveryIndex } from '@gyblos/discovery-index/app';
import { PUBLISH_MODES } from '@gyblos/discovery-index/constants';
import { createMemoryStorage } from '@gyblos/discovery-index/storage';
import { MAINNET_IDENTITY_REGISTRY } from '@gyblos/identity/registry';
import { IDENTITY_ACCEPTANCE } from '@gyblos/lab-harness/acceptance/identity-constants';
import { createAcceptanceRegistry } from '@gyblos/lab-harness/acceptance/identity-registry';
import { nodeKeySigner } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { readBuyerConfig, writeBuyerConfig } from './buyer-config';

export function freeIndex() {
  const nodeIds = new Set<string>();
  const index = createDiscoveryIndex({
    network: SOLANA_NETWORKS.MAINNET,
    development: true,
    storage: createMemoryStorage(),
    publishers: { mode: PUBLISH_MODES.ALLOWLIST, nodeIds },
    now: Date.now,
  });
  let reads = 0;
  return {
    allow: (nodeId: string) => nodeIds.add(nodeId),
    async fetch(request: Request) {
      if (request.method !== 'GET') return index.request(request);
      reads++;
      const url = new URL(request.url);
      return index.request(
        new Request('http://127.0.0.1:9' + url.pathname + url.search, request),
      );
    },
    reads: () => reads,
  };
}

export async function verifyIdentity(
  clean: AsyncDisposableStack,
  seller: { owner: string; nodeId: string },
) {
  const registry = await createAcceptanceRegistry(
    new AbortController().signal,
    MAINNET_IDENTITY_REGISTRY,
  );
  clean.defer(registry.close);
  await registry.bind(
    {
      nodeId: seller.nodeId,
      owner: address(seller.owner),
      nodeSigner: await nodeKeySigner(P2P_ROLES.SELLER, process.env),
    },
    IDENTITY_ACCEPTANCE.initialSequence,
  );
  const path = rolePathIn(process.env, P2P_ROLES.BUYER, ROLE_FILES.buyerConfig);
  const config = parseBuyerSelectionConfig(await readBuyerConfig(path));
  assert.ok(config.identity);
  config.identity.rpcUrl = registry.url;
  await writeBuyerConfig(path, config);
  return registry;
}
