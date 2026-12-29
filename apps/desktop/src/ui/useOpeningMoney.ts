import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';

import type { DesktopChannelList, ElsewhereChannel } from '../channels-model';
import type { BuyerFunding } from '../funding/model';
import {
  everyWhileVisible,
  whenVisible,
  whenVisibleAfter,
} from './balance-watch';
import { CHANNEL_ROWS, unreadPollMs } from './channel-rows';
import { countedOnce } from './opening-money';
import {
  balanceReadsIdle,
  balanceReadsStarted,
  observeBuyerFunding,
  openingMoney,
  walletRead,
} from './useBuyerFunding';

type Wallet = ReturnType<typeof walletRead>;
let lastElsewhere: { wallet: string; found: ElsewhereChannel[] } | undefined;
let mismatches = 0;
let rereading = false;

function askNewerBalance(payer: string) {
  if (rereading) return;
  rereading = true;
  const delay = mismatches === 0 ? 0 : unreadPollMs(mismatches);
  mismatches++;
  whenVisibleAfter(delay, () => {
    void balanceReadsIdle()
      .then(() => observeBuyerFunding(payer))
      .finally(() => {
        rereading = false;
      });
  });
}

function withLastElsewhere(list: DesktopChannelList, before: Wallet) {
  const wallet = walletRead();
  if (!wallet || wallet.key !== before?.key) return list;
  const { elsewhere, walletAtomic, ...own } = list;
  const last =
    lastElsewhere?.wallet === wallet.key ? lastElsewhere.found : undefined;
  if (elsewhere && walletAtomic === wallet.balanceAtomic) {
    lastElsewhere = { wallet: wallet.key, found: elsewhere };
    mismatches = 0;
    return list;
  }
  if (elsewhere) {
    if (!elsewhere.length && !last?.length) return list;
    askNewerBalance(wallet.payer);
  }
  return last ? { ...own, elsewhere: last } : own;
}

export async function listDesktopChannels() {
  const listed = openingMoney().listing();
  const wallet = walletRead();
  const read = (await window.desktopChannels?.list().catch(() => null)) ?? null;
  const list = read && withLastElsewhere(read, wallet);
  const count = () => listed(list?.channels ?? null, balanceReadsStarted());
  return { list, count };
}

let listing = false;
async function listOnce() {
  if (listing) return;
  listing = true;
  const { count } = await listDesktopChannels();
  listing = false;
  count();
}

export function useOpeningMoney() {
  const { subscribe, snapshot } = openingMoney();
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function useCountedOnce(funding: BuyerFunding | null) {
  const { inWallet, gaveUp } = useOpeningMoney();
  return useMemo(
    () => countedOnce(funding, { inWallet, gaveUp }),
    [funding, inWallet, gaveUp],
  );
}

export function useListsChannels(enabled: boolean) {
  useLayoutEffect(() => {
    if (enabled) return openingMoney().shownElsewhere();
  }, [enabled]);
}

export function useOpeningWatch(payer: string | undefined, busy: boolean) {
  const { inWallet, listed, opening, owed, elsewhere, gaveUp } =
    useOpeningMoney();
  useLayoutEffect(() => {
    if (payer) openingMoney().follow(payer);
  }, [payer]);
  useEffect(() => {
    if (payer && busy && openingMoney().stale())
      return whenVisible(() => void observeBuyerFunding(payer));
  }, [payer, busy]);
  const unlisted = !!payer && !listed && inWallet === null;
  useEffect(() => {
    if (!unlisted) return;
    const show = () => openingMoney().unlisted();
    const timer = setTimeout(show, CHANNEL_ROWS.firstListMs);
    return () => clearTimeout(timer);
  }, [unlisted]);
  const waiting =
    !!payer &&
    (!listed || owed || inWallet === null || (opening && !elsewhere));
  useEffect(() => {
    if (!waiting) return;
    const check = () => {
      if (!elsewhere || !listed) void listOnce();
      if (owed && !gaveUp) void observeBuyerFunding(payer);
    };
    const cancel = whenVisible(check);
    const stop = everyWhileVisible(CHANNEL_ROWS.pollMs, () => {
      check();
      openingMoney().checked();
    });
    return () => {
      cancel();
      stop();
    };
  }, [waiting, elsewhere, listed, owed, gaveUp, payer]);
}
