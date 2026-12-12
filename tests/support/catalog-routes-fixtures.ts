import { DEVNET, DEVNET_USDC } from '@gyblos/config';
import {
  CATALOG_STATE,
  type AnnouncedModel,
  type NetworkCatalog,
} from '@gyblos/node/catalog-model';
import { signPublicV2 } from '@gyblos/protocol/public-v2';

import { discoverySeller } from './discovery-fixture';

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

export async function pricedSeller(modelId: string) {
  const source = await discoverySeller({ modelId });
  const signedCatalog = {
    ...source.catalog,
    models: source.catalog.models.map((model) => ({
      ...model,
      pricing: {
        ...model.pricing,
        network: DEVNET,
        asset: DEVNET_USDC,
        inputAtomicPerMtok: '0',
        outputAtomicPerMtok: '0',
      },
    })),
  };
  return {
    signed: {
      catalog: await signPublicV2(signedCatalog, source.signer),
      presence: await source.presenceFor(signedCatalog),
    },
  };
}
