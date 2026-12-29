import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';

import type { DesktopChannelList } from '../channels-model';
import type { BuyerFunding } from '../funding/model';
import {
  everyWhileVisible,
  whenVisible,
  whenVisibleAfter,
} from './balance-watch';
import { CHANNEL_ROWS, unreadPollMs } from './channel-rows';
import { channelsAsBefore, payable } from './last-read';
import { countedOnce } from './opening-money';
import {
  balanceReadsIdle,
  balanceReadsStarted,
  observeBuyerFunding,
  openingMoney,
  walletRead,
} from './useBuyerFunding';

let lastRead: { wallet: string; list: DesktopChannelList } | undefined;
let mismatched = { payer: '', count: 0 };
let rereading = '';
let asking = false;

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

function withLastRead(list: DesktopChannelList): DesktopChannelList {
  const wallet = walletRead();
  if (!wallet) return list;
  const { elsewhere, wallet: searched, ...own } = list;
  const searchedFor = searched?.payer ?? wallet.payer;
  if (
    searchedFor !== wallet.payer ||
    openingMoney().followsAnother(searchedFor)
  )
    return own;
  const { payer, balanceAtomic } = wallet;
  if (elsewhere && !searched) return list;
  const read = searched && {
    ...list,
    channels: payable(list.channels, searched.balanceAtomic),
  };
  if (read?.wallet?.balanceAtomic === balanceAtomic) {
    lastRead = { wallet: wallet.key, list: read };
    mismatched.count = 0;
    return read;
  }
  if (read) askNewerBalance(payer);
  const channels =
    lastRead?.wallet === wallet.key
      ? channelsAsBefore(list.channels, lastRead.list.channels)
      : null;
  if (!lastRead || !channels) return read ?? own;
  return {
    ...own,
    channels: payable(channels, balanceAtomic),
    elsewhere: lastRead.list.elsewhere,
    wallet: { payer, balanceAtomic },
  };
}

export async function listDesktopChannels() {
  const listed = openingMoney().listing();
  const shown = asking ? undefined : (walletRead()?.balanceAtomic ?? null);
  const read =
    (await window.desktopChannels?.list(shown).catch(() => null)) ?? null;
  const list = read && withLastRead(read);
  const count = () =>
    listed(
      list?.channels ?? null,
      balanceReadsStarted(),
      undefined,
      list?.wallet?.balanceAtomic,
    );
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
  useLayoutEffect(() => {
    asking = busy;
    return () => {
      asking = false;
    };
  }, [busy]);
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
