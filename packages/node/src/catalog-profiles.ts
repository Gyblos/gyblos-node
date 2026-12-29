import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import type {
  ModelSelection,
  PublicCatalogV2,
} from '@gyblos/protocol/control-types';
import { supportsBaseProfile } from '@gyblos/protocol/public-v2';

import { NETWORK_CATALOG, type AnnouncedModel } from './catalog-model';
import { sellerFingerprint } from './catalog-reader';

interface Revision {
  sequence: number;
  excluded: Set<string>;
}

const key = ({ modelId, variant, quantization }: ModelSelection) =>
  JSON.stringify([modelId, variant, quantization]);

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

  observe = (catalog: PublicCatalogV2) => {
    const seller = sellerFingerprint(catalog.nodeId);
    const previous = this.latest.get(seller);
    if (previous && previous.sequence >= catalog.sequence) return;
    this.record(seller, {
      sequence: catalog.sequence,
      excluded: new Set(
        catalog.models.filter((model) => !supportsBaseProfile(model)).map(key),
      ),
    });
  };

  allows = (model: AnnouncedModel | BuyerSellerChoice) => {
    const seller =
      'nodeId' in model
        ? sellerFingerprint(model.nodeId)
        : model.sellerFingerprint;
    return !seller || !this.latest.get(seller)?.excluded.has(key(model));
  };

  current(choice?: BuyerSellerChoice) {
    return choice && this.allows(choice) ? choice : undefined;
  }
}
