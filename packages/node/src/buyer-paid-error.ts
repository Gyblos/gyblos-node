// The paid buyer's static refusals, raised before any payment.
import { BUYER_ROUTING_CODES } from '@gyblos/core/constants';
import { batchError } from '@gyblos/protocol/batch-channel';
import { BatchClientError } from '@gyblos/transport-iroh/batch-client';

import type { PaidBuyerCode } from './constants';
import type { SessionApproval } from './session-accounting';

export class PaidBuyerError extends Error {
  constructor(readonly code: PaidBuyerCode) {
    super(code);
    this.name = 'PaidBuyerError';
  }
}

export class PaidUndeliveredError extends BatchClientError {
  constructor(
    failure: unknown,
    readonly nodeId: string,
    readonly approval: SessionApproval,
  ) {
    const { code, remote } = batchError(failure);
    super(code, true, remote);
    this.name = 'PaidUndeliveredError';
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
