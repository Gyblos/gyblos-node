import { useCallback, useEffect, useRef, useState } from 'react';

import type { DesktopChannelList } from '../channels-model';
import {
  CHANNEL_ROWS,
  channelMoneyKey,
  hasOpeningChannel,
  hasReturningChannel,
  landedChannels,
  landedChannelsKey,
  openChannelsAtomic,
  openingChannelsAtomic,
} from './channel-rows';
import { balanceReadsStarted } from './useBuyerFunding';

type OpenChannels = {
  list: DesktopChannelList | null;
  balanceAtomic: string | null;
  balanceSince: number;
  moneyKey: string;
  changedAfter: number;
};
const NONE_READ: OpenChannels = {
  list: null,
  balanceAtomic: null,
  balanceSince: 0,
  moneyKey: '',
  changedAfter: 0,
};

function channelMoney(list: DesktopChannelList | null) {
  const rows = list?.channels;
  const opening = list ? hasOpeningChannel(list.channels) : false;
  return {
    heldAtomic: list ? String(openChannelsAtomic(list.channels)) : null,
    openingAtomic: rows ? String(openingChannelsAtomic(rows)) : null,
    opening,
    channels: rows ? landedChannelsKey(rows) : '',
    landed: rows ? landedChannels(rows) : [],
    returning: !!rows && hasReturningChannel(rows),
  };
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
  const [read, setRead] = useState(NONE_READ);
  const [readFor, setReadFor] = useState(payer);
  if (readFor !== payer) {
    setReadFor(payer);
    setRead(NONE_READ);
  }
  const sequence = useRef(0);
  const settled = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++sequence.current;
    const list =
      (await window.desktopChannels?.list().catch(() => null)) ?? null;
    if (id !== sequence.current) return;
    settled.current = id;
    const key = channelMoneyKey(list);
    const started = balanceReadsStarted();
    setRead(({ moneyKey, changedAfter }) => ({
      list,
      balanceAtomic,
      balanceSince,
      moneyKey: key ?? moneyKey,
      changedAfter: key !== null && key !== moneyKey ? started : changedAfter,
    }));
  }, [balanceAtomic, balanceSince]);
  useEffect(
    () => () => {
      sequence.current++;
    },
    [payer],
  );
  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled, busy, payer, preparedAt, refresh]);
  useEffect(() => {
    if (!enabled) return;
    const until = preparedAt + CHANNEL_ROWS.preparedWatchMs;
    if (Date.now() >= until) return;
    const timer = setInterval(() => {
      if (Date.now() >= until) clearInterval(timer);
      else if (settled.current === sequence.current) void refresh();
    }, CHANNEL_ROWS.preparedPollMs);
    return () => clearInterval(timer);
  }, [enabled, preparedAt, refresh]);
  const { list } = read;
  const money = channelMoney(list);
  const { opening, openingAtomic } = money;
  const waiting = enabled && (opening || BigInt(openingAtomic ?? '0') > 0n);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      if (settled.current === sequence.current) void refresh();
    }, CHANNEL_ROWS.pollMs);
    return () => clearInterval(timer);
  }, [waiting, refresh]);
  return {
    ...money,
    refresh,
    changedAfter: read.changedAfter,
    balanceAtomic: read.balanceAtomic,
    balanceSince: read.balanceSince,
  };
}
