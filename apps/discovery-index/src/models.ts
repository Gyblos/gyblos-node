import { SELLER_HTTPS } from '@gyblos/protocol/constants';
import { HTTPS_PEER } from '@gyblos/protocol/https-peer';

import { DISCOVERY_INDEX_LIMITS, INDEX_ERRORS } from './constants';
import { indexFail } from './errors';
import { catalogIdentity, type ModelRegistryStore } from './model-registry';
import type { DiscoveryStorage } from './storage';

export function parseModelsQuery(url: URL, allowHttps = false) {
  if (!url.search) return '';
  if (
    !allowHttps ||
    url.searchParams.size !== 1 ||
    url.searchParams.get(SELLER_HTTPS.transport) !== HTTPS_PEER.scheme
  )
    indexFail(INDEX_ERRORS.INVALID_QUERY);
  return '?' + url.searchParams.toString();
}

export async function modelsPage(
  storage: DiscoveryStorage,
  now: number,
  https: boolean,
) {
  const rows = await storage.models(
    now,
    DISCOVERY_INDEX_LIMITS.maxModels,
    https,
  );
  const models = rows.map((row) => ({ id: row.modelId, sellers: row.sellers }));
  return JSON.stringify({
    models,
    generatedAt: now,
    ...(https && { [SELLER_HTTPS.transport]: HTTPS_PEER.scheme }),
  });
}

export async function modelCatalogPage(
  storage: DiscoveryStorage,
  {
    now: clock,
    modelRegistry: registry,
  }: { now: () => number; modelRegistry: ModelRegistryStore | undefined },
) {
  const now = clock();
  const rows = await storage.models(now, DISCOVERY_INDEX_LIMITS.maxModels);
  const ids = rows.map((row) => row.modelId);
  const entries = registry ? await registry.get(ids).catch(() => []) : [];
  const byId = new Map(entries.map((entry) => [entry.modelId, entry]));
  const models = rows.map((row) => ({
    id: row.modelId,
    sellers: row.sellers,
    ...catalogIdentity(row.modelId, byId.get(row.modelId)),
  }));
  return JSON.stringify({ models, generatedAt: now });
}
