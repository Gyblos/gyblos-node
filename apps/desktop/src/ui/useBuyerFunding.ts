// Discard obsolete balance reads when the selected offer or buyer changes.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import type { BuyerFunding } from '../funding/model';
import { whenVisible, whenVisibleAfter } from './balance-watch';
import {
  createBuyerFundingReads,
  createSharedBalance,
  withSharedBalance,
  type OrderedFunding,
} from './buyer-funding-reads';
import { subscribeBuyerFundingRefresh } from './buyer-funding-refresh';
import { createOpeningMoney } from './opening-money';
import { balanceRetryDelay } from './status-balance';

async function loadBuyerFunding(payer?: string, offerId?: string) {
  try {
    const funding = (await window.desktopFunding?.balance(offerId)) ?? null;
    return payer && funding?.payer !== payer ? null : funding;
  } catch {
    return null;
  }
}

let sharedBalance: ReturnType<typeof createSharedBalance> | undefined;
function shared() {
  sharedBalance ??= createSharedBalance();
  return sharedBalance;
}

let sharedOpening: ReturnType<typeof createOpeningMoney> | undefined;
export function openingMoney() {
  sharedOpening ??= createOpeningMoney();
  return sharedOpening;
}

export const balanceReadsStarted = () => shared().started();
export function walletRead() {
  const funding = shared().newest()?.funding;
  if (!funding) return null;
  const { payer, network, balanceAtomic } = funding;
  if (balanceAtomic === null) return null;
  return {
    payer,
    balanceAtomic,
    key: [payer, network, balanceAtomic].join(' '),
  };
}
export const balanceReadsIdle = () => shared().whenIdle();

export async function observeBuyerFunding(
  payer?: string,
  offerId?: string,
): Promise<OrderedFunding> {
  const order = shared().begin();
  const funding = await loadBuyerFunding(payer, offerId);
  const since = shared().end(order);
  if (funding) {
    openingMoney().read(funding, order, since);
    shared().publish(order, funding, since);
  }
  return { order, since, funding };
}

type BuyerFundingSnapshot = OrderedFunding & {
  payer?: string;
  offerId?: string;
  attempt: number;
};
type FundingReads = ReturnType<typeof createBuyerFundingReads<OrderedFunding>>;

function useSharedSnapshot<T extends OrderedFunding>(snapshot: T | undefined) {
  const { subscribe, newest } = shared();
  const latest = useSyncExternalStore(subscribe, newest, newest);
  return useMemo(
    () => snapshot && withSharedBalance(snapshot, latest),
    [snapshot, latest],
  );
}

export function useUnreadWallet(
  unread: boolean,
  payer: string | undefined,
  since: number,
) {
  const [own, setOwn] = useState<OrderedFunding>();
  const [ownFor, setOwnFor] = useState(payer);
  if (ownFor !== payer || (!unread && own)) {
    setOwnFor(payer);
    setOwn(undefined);
  }
  useEffect(() => {
    if (!unread) return;
    let live = true;
    const cancel = whenVisible(
      () =>
        void observeBuyerFunding(payer).then((read) => {
          if (live) setOwn(read);
        }),
    );
    return () => {
      live = false;
      cancel();
    };
  }, [unread, payer, since]);
  return useSharedSnapshot(unread ? own : undefined);
}

function useBalanceReread(key: string | null | undefined, reread: () => void) {
  const seen = useRef({ key, known: key != null });
  useEffect(() => {
    if (seen.current.key === key) return;
    const { known } = seen.current;
    seen.current = { key, known: known || key != null };
    if (known && key != null) return whenVisible(reread);
  }, [key, reread]);
}

function useBalanceRetry(
  snapshot: BuyerFundingSnapshot | undefined,
  {
    enabled,
    payer,
    offerId,
    attempt,
    reread,
  }: {
    enabled: boolean;
    payer?: string;
    offerId?: string;
    attempt: number;
    reread: () => void;
  },
) {
  const retry = useRef({ key: '', count: 0 });
  useEffect(() => {
    if (
      !enabled ||
      !snapshot ||
      snapshot.payer !== payer ||
      snapshot.offerId !== offerId ||
      snapshot.attempt !== attempt
    )
      return;
    const key = payer + '\0' + offerId;
    if (retry.current.key !== key) retry.current = { key, count: 0 };
    if (snapshot.funding?.balanceAtomic != null) retry.current.count = 0;
    const delay = balanceRetryDelay(
      snapshot.funding,
      retry.current.count,
      payer,
    );
    if (delay === null) return;
    retry.current.count += 1;
    return whenVisibleAfter(delay, reread);
  }, [snapshot, enabled, payer, offerId, attempt, reread]);
}

export function useBuyerFunding(
  payer?: string,
  offerId?: string,
  enabled = true,
  {
    followRefresh = false,
    rereadOn,
  }: { followRefresh?: boolean; rereadOn?: string | null } = {},
) {
  const [attempt, setAttempt] = useState(0);
  const [own, setSnapshot] = useState<BuyerFundingSnapshot>();
  const snapshot = useSharedSnapshot(own);
  const [enabledBefore, setEnabledBefore] = useState(enabled);
  if (enabledBefore !== enabled) {
    setEnabledBefore(enabled);
    setSnapshot(undefined);
  }
  const [reads] = useState<FundingReads>(() => createBuyerFundingReads());
  const read = useCallback(async () => {
    const started = reads.start(payer, offerId, () =>
      observeBuyerFunding(payer, offerId),
    );
    const observed = await started.funding;
    const current = reads.isCurrent(started);
    if (current) setSnapshot({ payer, offerId, attempt, ...observed });
    return { current, funding: observed.funding };
  }, [payer, offerId, attempt, reads]);
  const reread = useCallback(() => {
    if (enabled) void read();
  }, [enabled, read]);
  const verify = useCallback(async () => {
    const pending = read();
    setSnapshot(undefined);
    const { current, funding } = await pending;
    if (current) return funding;
    const newest = await reads.newestFor(payer, offerId)?.funding;
    return newest?.funding ?? null;
  }, [payer, offerId, reads, read]);
  useLayoutEffect(() => {
    const cancel = enabled ? whenVisible(() => void verify()) : undefined;
    return () => {
      cancel?.();
      reads.cancel();
    };
  }, [enabled, verify, reads]);
  useEffect(() => {
    if (!followRefresh) return;
    return subscribeBuyerFundingRefresh(() => setAttempt((n) => n + 1));
  }, [followRefresh]);
  useBalanceRetry(snapshot, {
    enabled,
    payer,
    offerId,
    attempt,
    reread,
  });
  useBalanceReread(rereadOn, reread);
  const current =
    enabled &&
    snapshot &&
    snapshot.payer === payer &&
    snapshot.offerId === offerId &&
    snapshot.attempt === attempt;
  return {
    loading: enabled && !current,
    funding: current ? snapshot.funding : null,
    since: current ? snapshot.since : 0,
    verify,
    refresh: () => setAttempt((n) => n + 1),
  };
}
