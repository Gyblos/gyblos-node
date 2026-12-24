import { useEffect, useLayoutEffect, useState } from 'react';

import type { BuyerFunding } from '../funding/model';
import {
  everyWhileVisible,
  whenVisible,
  whenVisibleAfter,
} from './balance-watch';
import { CHANNEL_ROWS } from './channel-rows';
import {
  knownTotal,
  MONEY_AGREEMENT,
  moneyAgreement,
  refundUnseen,
  type KnownTotal,
  type LandedMoney,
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

type Reading = Parameters<typeof knownTotal>[1] &
  Pick<LandedMoney, 'landed'> & { settled: boolean };

function useUnseenRefund(
  active: boolean,
  wallet: Pick<BuyerFunding, 'payer' | 'network'> | null,
  read: Reading,
  { poll, refresh }: { poll: () => void; refresh: () => Promise<boolean> },
) {
  const [last, setLast] = useState<(LandedMoney & { since: number }) | null>(
    null,
  );
  const [lastOwner, setLastOwner] = useState<string | null>(null);
  const [doubted, setDoubted] = useState<string | null>(null);
  const [due, setDue] = useState<string | null>(null);
  const [waived, setWaived] = useState<string | null>(null);
  const { balanceAtomic, landed, since } = read;
  const owner = wallet && wallet.payer + wallet.network;
  const changed = owner !== null && owner !== lastOwner;
  const reading =
    read.settled && balanceAtomic !== null && read.openingAtomic === '0'
      ? { balanceAtomic, landed, since }
      : null;
  const compared = changed ? null : last;
  let doubt = changed ? null : doubted;
  if (reading)
    doubt =
      compared && refundUnseen(compared, reading)
        ? reading.balanceAtomic + ' ' + read.channels
        : null;
  const unseen = doubt !== null && (doubt !== waived || !read.agreed);
  const confirmed = reading && read.agreed && !unseen ? reading : compared;
  if (changed) setLastOwner(owner);
  if (confirmed?.since !== last?.since) setLast(confirmed);
  if (doubt !== doubted) setDoubted(doubt);
  if (doubt === null && waived !== null) setWaived(null);
  if (doubt === null && due !== null) setDue(null);
  useEffect(() => {
    if (doubted === null) return;
    const timer = setTimeout(
      () => setDue(doubted),
      CHANNEL_ROWS.unseenRefundMs,
    );
    return () => clearTimeout(timer);
  }, [doubted]);
  const ending = active && doubted !== null && due === doubted;
  useEffect(() => {
    if (!ending) return;
    let live = true;
    const list = async () => {
      const listed = await refresh();
      if (!live) return;
      if (listed) setWaived(doubted);
      else await list();
    };
    const cancel = whenVisible(() => void list());
    return () => {
      live = false;
      cancel();
    };
  }, [ending, doubted, refresh]);
  const waiting = active && unseen;
  useEffect(() => {
    if (!waiting) return;
    return everyWhileVisible(CHANNEL_ROWS.pollMs, poll);
  }, [waiting, poll]);
  return unseen;
}

function useKnownTotal(
  active: boolean,
  busy: boolean,
  wallet: Pick<BuyerFunding, 'payer' | 'network'> | null,
  reading: Parameters<typeof knownTotal>[1],
) {
  const [known, setKnown] = useState<KnownTotal | null>(null);
  const [knownFor, setKnownFor] = useState('');
  const [expired, setExpired] = useState(0);
  const opening = BigInt(reading.openingAtomic ?? '0') > 0n;
  const owner = wallet ? wallet.payer + wallet.network : knownFor;
  const kept =
    known && known.since > expired && owner === knownFor && (active || opening)
      ? known
      : null;
  const next = knownTotal(kept, {
    ...reading,
    agreed: reading.agreed && reading.since > expired,
  });
  if (owner !== knownFor) setKnownFor(owner);
  if (next !== known) setKnown(next);
  const confirmed = next?.since;
  useLayoutEffect(() => {
    if (confirmed === undefined) return;
    const expire = () => setExpired(confirmed);
    const age = Math.max(0, Date.now() - confirmed);
    const left = CHANNEL_ROWS.openingTotalMs - age;
    if (left <= 0) return expire();
    const timer = setTimeout(expire, left);
    return () => clearTimeout(timer);
  }, [confirmed, opening]);
  const renew =
    active && busy && !opening && !next && wallet ? wallet.payer : null;
  useEffect(() => {
    if (renew) return whenVisible(() => void observeBuyerFunding(renew));
  }, [renew]);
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
  const settled = agreement === MONEY_AGREEMENT.AGREED;
  const read = {
    ...openChannels,
    balanceAtomic,
    since,
    settled,
    agreed: settled && openChannels.balanceSince === since,
  };
  const unseenRefund = useUnseenRefund(active, wallet, read, openChannels);
  const known = useKnownTotal(active, busy, wallet, {
    ...read,
    agreed: read.agreed && !unseenRefund,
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
      settling:
        (agreement === MONEY_AGREEMENT.SETTLING || unseenRefund) &&
        known === null,
    },
  };
}
