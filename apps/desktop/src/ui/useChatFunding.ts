import { useEffect, useState } from 'react';

import type { BuyerFunding } from '../funding/model';
import { whenVisible, whenVisibleAfter } from './balance-watch';
import { MONEY_AGREEMENT, moneyAgreement } from './composer-funding';
import { readBeside } from './read-beside';
import { balanceRetryDelay } from './status-balance';
import {
  balanceReadsIdle,
  observeBuyerFunding,
  useBuyerFunding,
  useUnreadWallet,
} from './useBuyerFunding';
import { useOpenChannels } from './useOpenChannels';
import { useCountedOnce, useOpeningMoney } from './useOpeningMoney';

function useNewerBalance(
  behind: boolean,
  changedAfter: number,
  payer: string | undefined,
) {
  const [failedAfter, setFailedAfter] = useState<number | null>(null);
  useEffect(() => {
    if (!behind) return;
    let live = true;
    let cancel = () => {};
    const read = async (retries: number) => {
      await balanceReadsIdle();
      if (!live) return;
      if (document.hidden) {
        cancel = whenVisible(() => void read(retries));
        return;
      }
      const { funding } = await observeBuyerFunding(payer);
      if (!live) return;
      if (funding?.balanceAtomic == null) setFailedAfter(changedAfter);
      const delay = balanceRetryDelay(null, retries, payer);
      if (delay !== null)
        cancel = whenVisibleAfter(delay, () => void read(retries + 1));
    };
    cancel = whenVisible(() => void read(0));
    return () => {
      live = false;
      cancel();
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
  const own = useBuyerFunding(payer, offerId, active && !!payer, {
    followRefresh: true,
  });
  const { funding, loading, refresh } = own;
  const unread = active && !!payer && !loading && funding === null;
  const unreadWallet = useUnreadWallet(unread, payer, own.since);
  const { funding: wallet, since } = unreadWallet ?? own;
  const balanceAtomic = wallet?.balanceAtomic ?? null;
  const listed = useOpenChannels(active && !loading, busy, {
    payer,
    balanceAtomic,
    balanceSince: since,
    preparedAt,
  });
  const beside = readBeside(listed.list, wallet);
  const paired = beside && !!listed.list?.wallet;
  const openChannels = beside ? listed : { ...listed, heldAtomic: null };
  const { changedAfter } = openChannels;
  const failedAfter = useNewerBalance(
    active && !paired && balanceAtomic !== null && since <= changedAfter,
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
  const unsettled = !paired && agreement === MONEY_AGREEMENT.SETTLING;
  const { funding: counted, unsure } = useCountedOnce(
    wallet && balanceAtomic && agreement === MONEY_AGREEMENT.UNREAD
      ? { ...wallet, balanceAtomic: null, lastBalanceAtomic: balanceAtomic }
      : wallet,
  );
  const money = useOpeningMoney();
  const opening = BigInt(openChannels.openingAtomic ?? '0') > 0n;
  return {
    funding,
    loading,
    refresh,
    openChannels,
    shown: {
      funding: counted,
      reading: unread && !unreadWallet,
      held: openChannels.heldAtomic,
      opening: openChannels.openingAtomic,
      unsure,
      settling:
        !beside ||
        listed.waits ||
        (opening ? money.refunding : unsettled && !money.landing),
    },
  };
}
