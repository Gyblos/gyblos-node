import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import type { DesktopChannelList } from '../channels-model';
import { everyWhileVisible, whenVisible } from './balance-watch';
import {
  CHANNEL_ROWS,
  channelMoneyKey,
  hasOpeningChannel,
  landedChannelsKey,
  openingChannelsAtomic,
  unreadPollMs,
  walletChannelsAtomic,
} from './channel-rows';
import { onJournalChange } from './journal-watch';
import {
  QUESTION_PHASE,
  questionPhase,
  useQuestionPhase,
} from './question-phase';
import { readBeside } from './read-beside';
import { balanceReadsStarted } from './useBuyerFunding';
import { listDesktopChannels, useListsChannels } from './useOpeningMoney';

type OpenChannels = {
  list: DesktopChannelList | null;
  balanceAtomic: string | null;
  startedSince: number;
  moneyKey: string;
  changedAfter: number;
  misses: number;
};
const NONE_READ: OpenChannels = {
  list: null,
  balanceAtomic: null,
  startedSince: 0,
  moneyKey: '',
  changedAfter: 0,
  misses: 0,
};

function channelMoney(list: DesktopChannelList | null) {
  const rows = list?.channels;
  const opening = list ? hasOpeningChannel(list.channels) : false;
  const held = list ? walletChannelsAtomic(list) : null;
  return {
    heldAtomic: held === null ? null : String(held),
    openingAtomic: rows ? String(openingChannelsAtomic(rows)) : null,
    opening,
    waits: !!list?.waits,
    channels: rows ? landedChannelsKey(rows) : '',
  };
}

function usePreparedWatch(
  enabled: boolean,
  preparedAt: number,
  poll: () => void,
) {
  useEffect(() => {
    if (!enabled) return;
    const until = preparedAt + CHANNEL_ROWS.preparedWatchMs;
    if (Date.now() >= until) return;
    const stop = everyWhileVisible(CHANNEL_ROWS.preparedPollMs, () => {
      if (Date.now() >= until) stop();
      else poll();
    });
    return stop;
  }, [enabled, preparedAt, poll]);
}

const isUnread = (
  list: DesktopChannelList | null,
  balanceAtomic: string | null,
) =>
  !!list &&
  (list.inferred ||
    !list.elsewhere ||
    !readBeside(list, balanceAtomic === null ? null : { balanceAtomic }));

function missesAfter(
  misses: number,
  list: DesktopChannelList | null,
  balanceAtomic: string | null,
) {
  if (!isUnread(list, balanceAtomic)) return 0;
  if (!list?.reused) return misses + 1;
  const held = list.inferred && questionPhase() !== QUESTION_PHASE.NONE;
  return held ? misses : Math.max(misses, 1);
}

function useListPoll(
  money: ReturnType<typeof channelMoney> | null,
  misses: number,
  poll: () => void,
) {
  const waiting = money?.opening || BigInt(money?.openingAtomic ?? '0') > 0n;
  const unreadMs = money && misses > 0 ? unreadPollMs(misses) : 0;
  const everyMs = waiting ? CHANNEL_ROWS.pollMs : unreadMs;
  useEffect(() => {
    if (everyMs === 0) return;
    return everyWhileVisible(everyMs, poll);
  }, [everyMs, poll]);
}

export function useOpenChannels(
  enabled: boolean,
  busy: boolean,
  {
    payer,
    balanceAtomic = null,
    balanceSince = 0,
    preparedAt = 0,
  }: {
    payer?: string;
    balanceAtomic?: string | null;
    balanceSince?: number;
    preparedAt?: number;
  } = {},
) {
  useListsChannels(enabled);
  const phase = useQuestionPhase();
  const [read, setRead] = useState(NONE_READ);
  const [readFor, setReadFor] = useState(payer);
  if (readFor !== payer) {
    setReadFor(payer);
    setRead(NONE_READ);
  }
  const sequence = useRef(0);
  const settled = useRef(0);
  const reading = useRef({ balanceAtomic, balanceSince });
  useLayoutEffect(() => {
    reading.current = { balanceAtomic, balanceSince };
  }, [balanceAtomic, balanceSince]);
  const refresh = useCallback(async () => {
    const id = ++sequence.current;
    const listedWith = reading.current;
    const { list, count } = await listDesktopChannels();
    if (id !== sequence.current) return false;
    count();
    settled.current = id;
    const newest = reading.current;
    const key = channelMoneyKey(list);
    const started = balanceReadsStarted();
    setRead(({ moneyKey, changedAfter, misses }) => ({
      list,
      balanceAtomic: listedWith.balanceAtomic,
      startedSince: listedWith.balanceSince,
      moneyKey: key ?? moneyKey,
      misses: missesAfter(misses, list, newest.balanceAtomic),
      changedAfter: key !== null && key !== moneyKey ? started : changedAfter,
    }));
    return true;
  }, []);
  const poll = useCallback(() => {
    if (settled.current === sequence.current) void refresh();
  }, [refresh]);
  useEffect(
    () => () => {
      sequence.current++;
    },
    [payer],
  );
  useEffect(() => {
    if (enabled) return whenVisible(() => void refresh());
  }, [enabled, busy, phase, payer, preparedAt, balanceAtomic, refresh]);
  useEffect(() => {
    if (enabled && read.startedSince !== balanceSince) return whenVisible(poll);
  }, [enabled, read, balanceSince, poll]);
  useEffect(() => {
    if (enabled) return onJournalChange(poll);
  }, [enabled, poll]);
  usePreparedWatch(enabled, preparedAt, poll);
  const money = channelMoney(read.list);
  if (!enabled && money.opening) setRead({ ...read, list: null });
  useListPoll(enabled ? money : null, read.misses, poll);
  return {
    ...money,
    list: read.list,
    refresh,
    poll,
    changedAfter: read.changedAfter,
    balanceAtomic: read.balanceAtomic,
  };
}
