import { PRICE_GUARD_VERDICTS } from '@gyblos/core/constants';
import { priceGuard } from '@gyblos/core/price-guard';
import { channelBlockerMessage } from '@gyblos/node/buyer-channel-message';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import {
  controlAtomic,
  controlObject,
} from '@gyblos/protocol/control-validation';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { DesktopBuyerFailure } from './buyer-error';
import { NEVER_SENT_REASON } from './never-sent';
import { PaidSellerLimitError } from './x402-model';

const SHOWN_PRICE_KEYS = ['inputAtomicPerMtok', 'outputAtomicPerMtok'];
const SELECT_AGAIN =
  'Pick the model again from the model menu to confirm its price.';

function shownPrices(value: unknown): TokenPricesV2 {
  try {
    const row = controlObject(value, SHOWN_PRICE_KEYS);
    return {
      inputAtomicPerMtok: controlAtomic(row.inputAtomicPerMtok),
      outputAtomicPerMtok: controlAtomic(row.outputAtomicPerMtok),
    };
  } catch {
    throw new PaidSellerLimitError(
      SELECT_AGAIN,
      NEVER_SENT_REASON.CHOOSE_AGAIN,
    );
  }
}

export function requireShownPrice(shown: unknown, live: BuyerSellerChoice) {
  const guard = priceGuard(shownPrices(shown), live);
  if (guard.verdict === PRICE_GUARD_VERDICTS.RISE)
    throw new DesktopBuyerFailure(
      SESSION_CODES.PRICE_CHANGED,
      channelBlockerMessage(SESSION_CODES.PRICE_CHANGED),
      true,
    );
}
