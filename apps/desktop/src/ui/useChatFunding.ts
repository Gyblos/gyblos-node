import { useEffect, useState } from 'react';

import type { BuyerFunding } from '../funding/model';
import { CHANNEL_ROWS } from './channel-rows';
import {
  knownTotal,
  MONEY_AGREEMENT,
  moneyAgreement,
  type KnownTotal,
} from './composer-funding';
import { balanceRetryDelay } from './status-balance';
import {
  balanceReadsIdle,
  observeBuyerFunding,
  useBuyerFunding,
  useUnreadWallet,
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

function useKnownTotal(
  active: boolean,
  wallet: Pick<BuyerFunding, 'payer' | 'network'> | null,
  reading: Parameters<typeof knownTotal>[1],
) {
  const [known, setKnown] = useState<KnownTotal | null>(null);
  const [knownFor, setKnownFor] = useState('');
  const opening = BigInt(reading.openingAtomic ?? '0') > 0n;
  const owner = wallet ? wallet.payer + wallet.network : knownFor;
  const kept = owner === knownFor && (active || opening) ? known : null;
  const next = knownTotal(kept, reading);
  if (owner !== knownFor) setKnownFor(owner);
  if (next !== known) setKnown(next);
  useEffect(() => {
    if (!opening) return;
    const timer = setTimeout(() => setKnown(null), CHANNEL_ROWS.openingTotalMs);
    return () => clearTimeout(timer);
  }, [opening]);
  return opening ? next : null;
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
  const { funding, loading, refresh, verify } = own;
  const unread = active && !!payer && !loading && funding === null;
  const unreadWallet = useUnreadWallet(unread, payer, own.since);
  const { funding: wallet, since } = unreadWallet ?? own;
  const balanceAtomic = wallet?.balanceAtomic ?? null;
  const openChannels = useOpenChannels(active && !loading, busy, {
    payer,
    balanceAtomic,
    balanceSince: since,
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
  const known = useKnownTotal(active, wallet, {
    balanceAtomic,
    heldAtomic: openChannels.heldAtomic,
    openingAtomic: openChannels.openingAtomic,
    agreed:
      agreement === MONEY_AGREEMENT.AGREED &&
      openChannels.balanceSince === since,
    returning: openChannels.returning,
  });
  return {
    funding,
    loading,
    refresh,
    verify,
    openChannels,
    shown: {
      funding:
        wallet && balanceAtomic && agreement === MONEY_AGREEMENT.UNREAD
          ? {
              ...wallet,
              balanceAtomic: null,
              lastBalanceAtomic: balanceAtomic,
            }
          : wallet,
      reading: unread && !unreadWallet,
      held: openChannels.heldAtomic,
      opening: openChannels.openingAtomic,
      known,
      settling: agreement === MONEY_AGREEMENT.SETTLING && known === null,
    },
  };
}
