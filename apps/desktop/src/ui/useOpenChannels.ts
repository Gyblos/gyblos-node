import { useCallback, useEffect, useRef, useState } from 'react';

import type { DesktopChannelList } from '../channels-model';
import {
  hasOpeningChannel,
  openChannelsAtomic,
  openingChannelsAtomic,
} from './channel-rows';

export function useOpenChannels(enabled: boolean, busy: boolean) {
  const [list, setList] = useState<DesktopChannelList | null>(null);
  const mounted = useRef(false);
  const refresh = useCallback(async () => {
    const next = await window.desktopChannels?.list().catch(() => null);
    if (mounted.current) setList(next ?? null);
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (enabled && !busy) void refresh();
  }, [enabled, busy, refresh]);
  return {
    heldAtomic: list ? String(openChannelsAtomic(list.channels)) : null,
    openingAtomic: list ? String(openingChannelsAtomic(list.channels)) : null,
    opening: list ? hasOpeningChannel(list.channels) : false,
    refresh,
  };
}
