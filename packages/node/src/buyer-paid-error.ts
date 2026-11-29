// The paid buyer's static refusals, raised before any payment.
import { BUYER_ROUTING_CODES } from '@gyblos/core/constants';

import type { PaidBuyerCode } from './constants';

export class PaidBuyerError extends Error {
  constructor(readonly code: PaidBuyerCode) {
    super(code);
    this.name = 'PaidBuyerError';
  }
}

export class UnsentSellerBusyError extends Error {
  readonly code = BUYER_ROUTING_CODES.BUSY;
  readonly neverSent = true;
  constructor(readonly nodeId: string) {
    super(BUYER_ROUTING_CODES.BUSY);
    this.name = 'UnsentSellerBusyError';
  }
}
