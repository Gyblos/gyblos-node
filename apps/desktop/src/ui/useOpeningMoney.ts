import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';

import {
  CHANNEL_SCAN,
  type ChannelScan,
  type DesktopChannel,
  type DesktopChannelList,
} from '../channels-model';
import type { BuyerFunding } from '../funding/model';
import {
  everyWhileVisible,
  whenVisible,
  whenVisibleAfter,
} from './balance-watch';
import { takeRefreshRequest } from './buyer-funding-refresh';
import { CHANNEL_ROWS, unreadPollMs } from './channel-rows';
import { channelsSince, payable } from './last-read';
import { countedOnce } from './opening-money';
import { QUESTION_PHASE, questionPhase } from './question-phase';
import {
  balanceReadsIdle,
  balanceReadsStarted,
  observeBuyerFunding,
  openingMoney,
  walletRead,
} from './useBuyerFunding';

let lastRead: { wallet: string; list: DesktopChannelList } | undefined;
type Listed = {
  list: DesktopChannelList;
  counted?: readonly DesktopChannel[];
};
let mismatched = { payer: '', count: 0 };
let rereading = '';
let unexplained = false;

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

function withLastRead(list: DesktopChannelList): Listed {
  const wallet = walletRead();
  if (!wallet) return { list };
  const { elsewhere, wallet: searched, ...own } = list;
  const searchedFor = searched?.payer ?? wallet.payer;
  if (
    searchedFor !== wallet.payer ||
    openingMoney().followsAnother(searchedFor)
  )
    return { list: own };
  const { payer, network, balanceAtomic } = wallet;
  if (elsewhere && !searched) return { list };
  const read = searched && {
    ...list,
    channels: payable(list.channels, searched.balanceAtomic),
  };
  if (read?.wallet?.balanceAtomic === balanceAtomic) {
    lastRead = { wallet: payer + network, list: read };
    mismatched.count = 0;
    return { list: read };
  }
  if (read) askNewerBalance(payer);
  const since =
    lastRead?.wallet === payer + network
      ? channelsSince(list.channels, lastRead.list, balanceAtomic)
      : null;
  if (!lastRead || !since) return { list: read ?? own };
  return {
    list: {
      ...own,
      channels: since.channels,
      elsewhere: since.elsewhere,
      wallet: { payer, balanceAtomic },
      inferred: true,
    },
    counted: since.counted,
  };
}

function scanNow(): ChannelScan {
  const phase = questionPhase();
  if (phase === QUESTION_PHASE.SENDING) return CHANNEL_SCAN.REUSE;
  if (takeRefreshRequest()) return CHANNEL_SCAN.FRESH;
  return phase === QUESTION_PHASE.ANSWERING && !unexplained
    ? CHANNEL_SCAN.CHANGED
    : CHANNEL_SCAN.USUAL;
}

export async function listDesktopChannels() {
  const listed = openingMoney().listing();
  const shown = walletRead()?.balanceAtomic ?? null;
  const scan = scanNow();
  const read =
    (await window.desktopChannels?.list({ scan, shown }).catch(() => null)) ??
    null;
  const { list: found, counted } = read ? withLastRead(read) : { list: null };
  unexplained = !!found && !found.elsewhere;
  const list: DesktopChannelList | null =
    unexplained && found && scan === CHANNEL_SCAN.REUSE
      ? { ...found, waits: true }
      : found;
  const count = () =>
    listed(
      counted ?? list?.channels ?? null,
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
