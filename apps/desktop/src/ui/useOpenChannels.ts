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
  landedChannels,
  landedChannelsKey,
  openingChannelsAtomic,
  walletChannelsAtomic,
} from './channel-rows';
import { balanceReadsStarted } from './useBuyerFunding';
import { listDesktopChannels, useListsChannels } from './useOpeningMoney';

type OpenChannels = {
  list: DesktopChannelList | null;
  balanceAtomic: string | null;
  balanceSince: number;
  startedSince: number;
  moneyKey: string;
  changedAfter: number;
};
const NONE_READ: OpenChannels = {
  list: null,
  balanceAtomic: null,
  balanceSince: 0,
  startedSince: 0,
  moneyKey: '',
  changedAfter: 0,
};

function channelMoney(list: DesktopChannelList | null) {
  const rows = list?.channels;
  const opening = list ? hasOpeningChannel(list.channels) : false;
  const held = list ? walletChannelsAtomic(list) : null;
  return {
    heldAtomic: held === null ? null : String(held),
    openingAtomic: rows ? String(openingChannelsAtomic(rows)) : null,
    opening,
    channels: rows ? landedChannelsKey(rows) : '',
    landed: [
      ...(rows ? landedChannels(rows) : []),
      ...(list?.elsewhere ?? []).map(({ channelId, heldAtomic }) => ({
        channelId,
        depositAtomic: heldAtomic,
        usedAtomic: '0',
      })),
    ],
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

const isUnread = (list: DesktopChannelList | null) => !!list && !list.elsewhere;

function useOpeningPoll(waiting: boolean, poll: () => void) {
  useEffect(() => {
    if (!waiting) return;
    return everyWhileVisible(CHANNEL_ROWS.pollMs, poll);
  }, [waiting, poll]);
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
    const same = newest.balanceAtomic === listedWith.balanceAtomic;
    const key = channelMoneyKey(list);
    const started = balanceReadsStarted();
    setRead(({ moneyKey, changedAfter }) => ({
      list,
      ...(same ? newest : listedWith),
      startedSince: listedWith.balanceSince,
      moneyKey: key ?? moneyKey,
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
  }, [enabled, busy, payer, preparedAt, balanceAtomic, refresh]);
  useEffect(() => {
    if (enabled && read.startedSince !== balanceSince) return whenVisible(poll);
  }, [enabled, read, balanceSince, poll]);
  usePreparedWatch(enabled, preparedAt, poll);
  const { list } = read;
  const money = channelMoney(list);
  const { opening, openingAtomic } = money;
  if (!enabled && opening) setRead({ ...read, list: null });
  const waiting = opening || BigInt(openingAtomic ?? '0') > 0n;
  useOpeningPoll(enabled && (waiting || isUnread(list)), poll);
  return {
    ...money,
    refresh,
    poll,
    changedAfter: read.changedAfter,
    balanceAtomic: read.balanceAtomic,
    balanceSince: read.balanceSince,
  };
}
