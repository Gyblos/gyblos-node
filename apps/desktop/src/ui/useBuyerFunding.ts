// Discard obsolete balance reads when the selected offer or buyer changes.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import type { BuyerFunding } from '../funding/model';
import { createBuyerFundingReads } from './buyer-funding-reads';
import { subscribeBuyerFundingRefresh } from './buyer-funding-refresh';
import { balanceRetryDelay } from './status-balance';

async function loadBuyerFunding(payer?: string, offerId?: string) {
  try {
    const funding = (await window.desktopFunding?.balance(offerId)) ?? null;
    return payer && funding?.payer !== payer ? null : funding;
  } catch {
    return null;
  }
}

type BuyerFundingSnapshot = {
  payer?: string;
  offerId?: string;
  attempt: number;
  funding: BuyerFunding | null;
};

function useBalanceRetry(
  snapshot: BuyerFundingSnapshot | undefined,
  {
    enabled,
    payer,
    offerId,
    attempt,
    reads,
    setSnapshot,
  }: {
    enabled: boolean;
    payer?: string;
    offerId?: string;
    attempt: number;
    reads: ReturnType<typeof createBuyerFundingReads<BuyerFunding | null>>;
    setSnapshot: (next: BuyerFundingSnapshot) => void;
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
    const timer = setTimeout(() => {
      const read = reads.start(payer, offerId, () =>
        loadBuyerFunding(payer, offerId),
      );
      void read.funding.then((funding) => {
        if (reads.isCurrent(read))
          setSnapshot({ payer, offerId, attempt, funding });
      });
    }, delay);
    return () => clearTimeout(timer);
  }, [snapshot, enabled, payer, offerId, attempt, reads, setSnapshot]);
}

export function useBuyerFunding(
  payer?: string,
  offerId?: string,
  enabled = true,
  { followRefresh = false }: { followRefresh?: boolean } = {},
) {
  const [attempt, setAttempt] = useState(0);
  const [snapshot, setSnapshot] = useState<{
    payer?: string;
    offerId?: string;
    attempt: number;
    funding: BuyerFunding | null;
  }>();
  const [enabledBefore, setEnabledBefore] = useState(enabled);
  if (enabledBefore !== enabled) {
    setEnabledBefore(enabled);
    setSnapshot(undefined);
  }
  const [reads] = useState(() =>
    createBuyerFundingReads<BuyerFunding | null>(),
  );
  const verify = useCallback(async () => {
    const read = reads.start(payer, offerId, () =>
      loadBuyerFunding(payer, offerId),
    );
    setSnapshot(undefined);
    const funding = await read.funding;
    if (reads.isCurrent(read)) {
      setSnapshot({ payer, offerId, attempt, funding });
      return funding;
    }
    const newest = reads.newestFor(payer, offerId);
    return newest ? newest.funding : null;
  }, [payer, offerId, attempt, reads]);
  useLayoutEffect(() => {
    if (enabled) void verify();
    return () => {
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
    reads,
    setSnapshot,
  });
  const current =
    enabled &&
    snapshot &&
    snapshot.payer === payer &&
    snapshot.offerId === offerId &&
    snapshot.attempt === attempt;
  return {
    loading: enabled && !current,
    funding: current ? snapshot.funding : null,
    verify,
    refresh: () => setAttempt((n) => n + 1),
  };
}
