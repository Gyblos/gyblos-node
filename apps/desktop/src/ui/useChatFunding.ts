import { useCallback, useState } from 'react';

import { MONEY_AGREEMENT, moneyAgreement } from './composer-funding';
import {
  observeBuyerFunding,
  useBalanceReread,
  useBuyerFunding,
} from './useBuyerFunding';
import { useOpenChannels } from './useOpenChannels';

export function useChatFunding({
  active,
  payer,
  offerId,
  busy,
}: {
  active: boolean;
  payer?: string;
  offerId?: string;
  busy: boolean;
}) {
  const { funding, order, loading, refresh, verify } = useBuyerFunding(
    payer,
    offerId,
    active && !!payer,
    { followRefresh: true },
  );
  const balanceAtomic = funding?.balanceAtomic ?? null;
  const openChannels = useOpenChannels(active && !loading, busy, balanceAtomic);
  const [failedOrder, setFailedOrder] = useState(0);
  const reread = useCallback(async () => {
    const observed = await observeBuyerFunding(payer);
    if (observed.funding?.balanceAtomic == null) setFailedOrder(observed.order);
  }, [payer]);
  useBalanceReread(openChannels.moneyKey, () => void reread());
  const agreement = moneyAgreement({
    balanceAtomic,
    order,
    failedOrder,
    listedWith: openChannels.balanceAtomic,
    changedAfter: openChannels.changedAfter,
  });
  return {
    funding,
    loading,
    refresh,
    verify,
    openChannels,
    shown: {
      funding:
        funding && balanceAtomic && agreement === MONEY_AGREEMENT.UNREAD
          ? {
              ...funding,
              balanceAtomic: null,
              lastBalanceAtomic: balanceAtomic,
            }
          : funding,
      held: openChannels.heldAtomic,
      opening: openChannels.openingAtomic,
      settling: agreement === MONEY_AGREEMENT.SETTLING,
    },
  };
}
