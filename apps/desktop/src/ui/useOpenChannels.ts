import { useCallback, useEffect, useRef, useState } from 'react';

import type { DesktopChannelList } from '../channels-model';
import {
  CHANNEL_ROWS,
  channelMoneyKey,
  hasOpeningChannel,
  openChannelsAtomic,
  openingChannelsAtomic,
} from './channel-rows';
import { balanceReadsStarted } from './useBuyerFunding';

type OpenChannels = {
  list: DesktopChannelList | null;
  balanceAtomic: string | null;
  moneyKey: string | null;
  changedAfter: number;
};
const NONE_READ: OpenChannels = {
  list: null,
  balanceAtomic: null,
  moneyKey: null,
  changedAfter: 0,
};

export function useOpenChannels(
  enabled: boolean,
  busy: boolean,
  balanceAtomic: string | null = null,
) {
  const [read, setRead] = useState(NONE_READ);
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++sequence.current;
    const list =
      (await window.desktopChannels?.list().catch(() => null)) ?? null;
    if (id !== sequence.current) return;
    const key = channelMoneyKey(list);
    const started = balanceReadsStarted();
    setRead(({ moneyKey, changedAfter }) => ({
      list,
      balanceAtomic,
      moneyKey: key ?? moneyKey,
      changedAfter:
        key !== null && moneyKey !== null && key !== moneyKey
          ? started
          : changedAfter,
    }));
  }, [balanceAtomic]);
  useEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );
  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled, busy, refresh]);
  const { list } = read;
  const opening = list ? hasOpeningChannel(list.channels) : false;
  const openingAtomic = list
    ? String(openingChannelsAtomic(list.channels))
    : null;
  const waiting = enabled && (opening || BigInt(openingAtomic ?? '0') > 0n);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void refresh(), CHANNEL_ROWS.pollMs);
    return () => clearInterval(timer);
  }, [waiting, refresh]);
  return {
    heldAtomic: list ? String(openChannelsAtomic(list.channels)) : null,
    openingAtomic,
    opening,
    refresh,
    moneyKey: read.moneyKey,
    changedAfter: read.changedAfter,
    balanceAtomic: read.balanceAtomic,
  };
}
