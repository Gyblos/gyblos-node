import { createCatalogRoutes } from '@gyblos/buyer/catalog-routes';
import {
  CATALOG_STATE,
  type AnnouncedModel,
  type NetworkCatalog,
} from '@gyblos/node/catalog-model';

export function announced(
  modelId: string,
  extra: Partial<AnnouncedModel> = {},
): AnnouncedModel {
  return {
    modelId,
    variant: null,
    quantization: null,
    contextTokens: 4096,
    announcements: 1,
    expiresAt: Number.MAX_SAFE_INTEGER,
    free: true,
    inputAtomicPerMtok: '0',
    outputAtomicPerMtok: '0',
    ...extra,
  };
}

export function catalog(models: AnnouncedModel[]): NetworkCatalog {
  return {
    state: CATALOG_STATE.READY,
    query: '',
    checkedAt: 1,
    models,
    truncated: false,
  };
}

export async function within<T>(work: Promise<T>, ms = 2000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('still running')), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

export function offeredRoutes(
  models: AnnouncedModel[],
  maxTokens: number,
  paid: boolean,
) {
  return createCatalogRoutes({
    read: async () => catalog(models),
    now: () => 0,
    maxTokens,
    paid,
  }).routes();
}
