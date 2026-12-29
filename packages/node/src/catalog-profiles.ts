import { createHash } from 'node:crypto';

import { usdcNetwork, type SolanaNetwork } from '@gyblos/config/network';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import type {
  PublicCatalogV2,
  PublicModelV2,
} from '@gyblos/protocol/control-types';
import { supportsBaseProfile } from '@gyblos/protocol/public-v2';

import { NETWORK_CATALOG, type AnnouncedModel } from './catalog-model';

interface Revision {
  sequence: number;
  offers: Set<string>;
}

type Pricing = PublicModelV2['pricing'];

export const isFree = (pricing: Pricing) =>
  pricing.inputAtomicPerMtok === '0' && pricing.outputAtomicPerMtok === '0';

export const isPayable = (pricing: Pricing, network: SolanaNetwork) =>
  !isFree(pricing) &&
  usdcNetwork({ network: pricing.network, mint: pricing.asset }) === network;

export function sellerFingerprint(nodeId: string) {
  return createHash('sha256').update(nodeId).digest('hex');
}

export function announcementKey(
  catalog: PublicCatalogV2,
  model: PublicModelV2,
) {
  return JSON.stringify([
    model.modelId,
    model.variant,
    model.quantization,
    model.contextTokens,
    isFree(model.pricing)
      ? null
      : [
          catalog.nodeId,
          catalog.owner,
          model.pricing.inputAtomicPerMtok,
          model.pricing.outputAtomicPerMtok,
        ],
  ]);
}
export const offerDigest = (key: string) =>
  createHash('sha256').update(key).digest('hex');

export class CatalogProfiles {
  private latest = new Map<string, Revision>();

  private record(seller: string, revision: Revision) {
    const previous = this.latest.get(seller);
    if (previous && previous.sequence >= revision.sequence) return;
    this.latest.delete(seller);
    this.latest.set(seller, revision);
    if (this.latest.size > NETWORK_CATALOG.MAX_KNOWN_SELLERS) {
      const first = this.latest.keys().next();
      if (!first.done) this.latest.delete(first.value);
    }
  }

  share(other: CatalogProfiles) {
    if (this.latest === other.latest) return;
    for (const [seller, revision] of other.latest)
      this.record(seller, revision);
    other.latest = this.latest;
  }

  observe = (catalog: PublicCatalogV2, network: SolanaNetwork) => {
    const seller = sellerFingerprint(catalog.nodeId);
    const previous = this.latest.get(seller);
    if (previous && previous.sequence >= catalog.sequence) return;
    this.record(seller, {
      sequence: catalog.sequence,
      offers: new Set(
        catalog.models
          .filter(
            (model) =>
              supportsBaseProfile(model) && isPayable(model.pricing, network),
          )
          .map((model) => offerDigest(announcementKey(catalog, model))),
      ),
    });
  };

  allows = ({ sellerFingerprint, offerId }: AnnouncedModel) =>
    !sellerFingerprint ||
    !offerId ||
    this.latest.get(sellerFingerprint)?.offers.has(offerId) === true;

  current(id: string, choice?: BuyerSellerChoice) {
    return choice &&
      this.latest.get(sellerFingerprint(choice.nodeId))?.offers.has(id)
      ? choice
      : undefined;
  }
}
