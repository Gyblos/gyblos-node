import { useEffect, useState } from 'react';

import { MONEY_AGREEMENT, moneyAgreement } from './composer-funding';
import { balanceRetryDelay } from './status-balance';
import {
  balanceReadsIdle,
  observeBuyerFunding,
  useBuyerFunding,
} from './useBuyerFunding';
import { useOpenChannels } from './useOpenChannels';

function useNewerBalance(
  behind: boolean,
  changedAfter: number,
  payer: string | undefined,
) {
  const [failedAfter, setFailedAfter] = useState<number | null>(null);
  useEffect(() => {
    if (!behind) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async (retries: number) => {
      await balanceReadsIdle();
      if (!live) return;
      const { funding } = await observeBuyerFunding(payer);
      if (!live) return;
      if (funding?.balanceAtomic == null) setFailedAfter(changedAfter);
      const delay = balanceRetryDelay(null, retries, payer);
      if (delay !== null)
        timer = setTimeout(() => void read(retries + 1), delay);
    };
    void read(0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [behind, changedAfter, payer]);
  return failedAfter;
}

export function useChatFunding({
  active,
  payer,
  offerId,
  busy,
  preparedAt,
}: {
  active: boolean;
  payer?: string;
  offerId?: string;
  busy: boolean;
  preparedAt?: number;
}) {
  const { funding, since, loading, refresh, verify } = useBuyerFunding(
    payer,
    offerId,
    active && !!payer,
    { followRefresh: true },
  );
  const balanceAtomic = funding?.balanceAtomic ?? null;
  const openChannels = useOpenChannels(active && !loading, busy, {
    payer,
    balanceAtomic,
    preparedAt,
  });
  const { changedAfter } = openChannels;
  const failedAfter = useNewerBalance(
    active && balanceAtomic !== null && since <= changedAfter,
    changedAfter,
    payer,
  );
  const agreement = moneyAgreement({
    balanceAtomic,
    since,
    failedAfter,
    listedWith: openChannels.balanceAtomic,
    changedAfter,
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
