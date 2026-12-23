// Each paid listing shows that seller’s price per million tokens. Selection requires confirmation.
import {
  CATALOG_STATE,
  sellerLabel,
  type NetworkCatalog,
} from '@gyblos/node/catalog-model';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';

import { DESKTOP_X402 } from '../x402/constants';
import { MODEL_CATEGORY, MODEL_SOURCE } from './constants';
import type { CatalogModel, ModelOption } from './model-types';

export function announcedModels(
  catalog: NetworkCatalog,
  now: number,
): (CatalogModel & { prices: TokenPricesV2 })[] {
  if (
    catalog.state !== CATALOG_STATE.READY ||
    catalog.checkedAt === null ||
    now < catalog.checkedAt
  )
    return [];
  return catalog.models
    .filter((item) => item.expiresAt > now)
    .map((item) => {
      const input = Number(item.inputAtomicPerMtok) / DESKTOP_X402.AMOUNT_SCALE;
      const output =
        Number(item.outputAtomicPerMtok) / DESKTOP_X402.AMOUNT_SCALE;
      const { free } = item;
      return {
        id:
          item.offerId ??
          JSON.stringify([
            item.modelId,
            item.variant,
            item.quantization,
            item.contextTokens,
            free,
          ]),
        ...(item.offerId && { offerId: item.offerId }),
        name: item.modelId,
        family:
          [
            item.sellerFingerprint &&
              'Seller ' + sellerLabel(item.sellerFingerprint),
            item.variant,
            item.quantization,
          ]
            .filter(Boolean)
            .join(', ') || 'Signed announcement',
        category: MODEL_CATEGORY.EVERYDAY,
        context: item.contextTokens.toLocaleString(),
        contextTokens: item.contextTokens,
        ...(item.sellerFingerprint && {
          seller: sellerLabel(item.sellerFingerprint),
        }),
        ...(item.variant && { variant: item.variant }),
        ...(item.quantization && { quantization: item.quantization }),
        providers: item.announcements,
        free,
        input,
        output,
        prices: {
          inputAtomicPerMtok: item.inputAtomicPerMtok,
          outputAtomicPerMtok: item.outputAtomicPerMtok,
        },
        source: MODEL_SOURCE.ANNOUNCED,
      };
    });
}

export function chatNetworkOptions(models: readonly ModelOption[]) {
  return models.filter((item) => item.source === MODEL_SOURCE.ANNOUNCED);
}

export function networkModelGroups(models: readonly ModelOption[]) {
  const groups = new Map<string, ModelOption[]>();
  for (const item of chatNetworkOptions(models)) {
    const offers = groups.get(item.name);
    if (offers) offers.push(item);
    else groups.set(item.name, [item]);
  }
  return groups;
}

export function automaticOffersAvailable(
  name: string,
  offers: readonly Pick<ModelOption, 'name' | 'free'>[],
  paidAuto: boolean,
) {
  return offers.some((item) => item.name === name && (item.free || paidAuto));
}
