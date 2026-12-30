import { canonicalJson } from '@gyblos/protocol';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { PaymentSessionTerms } from '@gyblos/protocol/payment-session';

export function preparedChannel(
  quote: SignedOfferV2,
  terms: PaymentSessionTerms,
  blocks: boolean,
  extended: boolean,
) {
  const blockWindow = quote.offer.blockWindow;
  const signature = quote.signature;
  const binding = canonicalJson(terms);
  let used = false;
  return {
    blockWindow,
    consume(
      current: SignedOfferV2,
      proposed: PaymentSessionTerms,
      blockMode: boolean,
      needsExtended: boolean,
    ) {
      if (
        used ||
        (needsExtended && !extended) ||
        current.signature !== signature ||
        canonicalJson(proposed) !== binding ||
        blockMode !== blocks
      )
        return false;
      used = true;
      return true;
    },
  };
}
