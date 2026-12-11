import { isSellerLabel } from '@gyblos/node/catalog-model';
import { buyerAtomic } from '@gyblos/protocol/buyer-api';

import { CHAT_ROLE, MESSAGE_STATE } from './ui/constants';

export function invalidContinuation(
  item: Record<string, unknown>,
  role: unknown,
  state: unknown,
) {
  return (
    ('seller' in item &&
      (!isSellerLabel(item.seller) || role !== CHAT_ROLE.ASSISTANT)) ||
    ('continuedDepositAtomic' in item &&
      (!buyerAtomic(item.continuedDepositAtomic) ||
        item.continuedDepositAtomic === '0' ||
        !('seller' in item) ||
        state !== MESSAGE_STATE.COMPLETE))
  );
}
export function continuationFields(item: Record<string, unknown>) {
  return {
    ...(isSellerLabel(item.seller) && { seller: item.seller }),
    ...(buyerAtomic(item.continuedDepositAtomic) && {
      continuedDepositAtomic: item.continuedDepositAtomic,
    }),
  };
}
