import { SELLER_HTTPS } from '@gyblos/protocol/constants';
import type { DiscoveryTransport } from '@gyblos/protocol/https-route';

import { DISCOVERY_INDEX_LIMITS, INDEX_ERRORS } from './constants';
import { indexFail } from './errors';
import { catalogIdentity, type ModelRegistryStore } from './model-registry';
import type { DiscoveryStorage } from './storage';
import { parseTransport } from './transport';

export function parseModelsQuery(url: URL, allowTransport = false) {
  if (!url.search) return undefined;
  if (
    !allowTransport ||
    url.searchParams.size !== 1 ||
    !url.searchParams.has(SELLER_HTTPS.transport)
  )
    indexFail(INDEX_ERRORS.INVALID_QUERY);
  return parseTransport(url.searchParams.get(SELLER_HTTPS.transport));
}

export async function modelsPage(
  storage: DiscoveryStorage,
  now: number,
  transport: DiscoveryTransport | undefined,
) {
  const rows = await storage.models(
    now,
    DISCOVERY_INDEX_LIMITS.maxModels,
    transport,
  );
  const models = rows.map((row) => ({ id: row.modelId, sellers: row.sellers }));
  return JSON.stringify({
    models,
    generatedAt: now,
    ...(transport && { [SELLER_HTTPS.transport]: transport }),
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
