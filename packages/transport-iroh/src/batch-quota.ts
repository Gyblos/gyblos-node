import { canonicalJson } from '@gyblos/protocol';
import {
  BATCH_METHODS,
  BatchChannelError,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import type { PaymentSessionTerms } from '@gyblos/protocol/payment-session';

import type { BatchChannelService } from './batch-server';

export interface FundedWindow {
  channelId: string;
  terms: Readonly<PaymentSessionTerms>;
  width: number;
}

export function windowLaunch(
  current: FundedWindow | undefined,
  channelId: string,
  request?: BatchChannelRequest,
) {
  if (!current || current.channelId !== channelId || !request) return false;
  if (request.method === BATCH_METHODS.EXECUTE)
    return (
      request.params.channelId === channelId &&
      request.params.quote.offer.blockWindow === current.width
    );
  if (
    request.method !== BATCH_METHODS.PREPARE &&
    request.method !== BATCH_METHODS.OPEN
  )
    return false;
  return (
    request.params.quote.offer.blockWindow === current.width &&
    (!request.params.terms ||
      canonicalJson(request.params.terms) === canonicalJson(current.terms))
  );
}

export interface ExecutionQuota {
  admit(): boolean;
  delivered(): void;
}
export const UNMETERED: ExecutionQuota = {
  admit: () => true,
  delivered: () => {},
};

export const meteredExecution = (
  service: BatchChannelService,
  quota: ExecutionQuota,
  check: () => void,
): BatchChannelService => ({
  async exchange(...args) {
    check();
    if (!quota.admit()) throw new BatchChannelError(PAID_EXECUTION_CODES.BUSY);
    const result = await service.exchange(...args);
    if ('bill' in result && BigInt(result.bill.chargedAtomic) > 0n)
      quota.delivered();
    return result;
  },
});
