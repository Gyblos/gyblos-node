import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import type { BatchChannelService } from './batch-server';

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
