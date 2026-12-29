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

let lastElsewhere: { wallet: string; found: ElsewhereChannel[] } | undefined;
let mismatched = { payer: '', count: 0 };
let rereading = '';

function askNewerBalance(payer: string) {
  if (rereading === payer) return;
  rereading = payer;
  const count = mismatched.payer === payer ? mismatched.count : 0;
  mismatched = { payer, count: count + 1 };
  const delay = count === 0 ? 0 : unreadPollMs(count);
  whenVisibleAfter(delay, () => {
    void balanceReadsIdle()
      .then(() => observeBuyerFunding(payer))
      .finally(() => {
        if (rereading === payer) rereading = '';
      });
  });
}

function withLastElsewhere(list: DesktopChannelList) {
  const wallet = walletRead();
  if (!wallet) return list;
  const { elsewhere, wallet: searched, ...own } = list;
  const searchedFor = searched?.payer ?? wallet.payer;
  if (
    searchedFor !== wallet.payer ||
    openingMoney().followsAnother(searchedFor)
  )
    return own;
  const last =
    lastElsewhere?.wallet === wallet.key ? lastElsewhere.found : undefined;
  if (elsewhere && searched?.balanceAtomic === wallet.balanceAtomic) {
    lastElsewhere = { wallet: wallet.key, found: elsewhere };
    mismatched.count = 0;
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
  const read = (await window.desktopChannels?.list().catch(() => null)) ?? null;
  const list = read && withLastElsewhere(read);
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
