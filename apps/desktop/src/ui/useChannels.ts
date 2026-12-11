import { useCallback, useEffect, useRef, useState } from 'react';

import { sellerLabel, type AnnouncedModel } from '../catalog/model';
import {
  CHANNEL_CLOSE_OUTCOME,
  type DesktopChannel,
  type DesktopChannelList,
} from '../channels-model';
import { CHANNEL_COPY, channelCloseMessage } from './channel-copy';
import {
  CHANNEL_ROWS,
  channelModel,
  channelNeedsAction,
  channelReturnsAtomic,
  channelView,
  sellerFingerprintHex,
  visibleChannels,
  type ChannelView,
} from './channel-rows';

const minutes = (seconds: number) =>
  Math.ceil((seconds * CHANNEL_ROWS.secondMs) / CHANNEL_ROWS.minuteMs);

export function useChannels(notify: (message: string) => void) {
  const [list, setList] = useState<DesktopChannelList | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [closing, setClosing] = useState<ReadonlySet<string>>(new Set());
  const [noAnswer, setNoAnswer] = useState<ReadonlyMap<string, number>>(
    new Map(),
  );
  const active = useRef(false);
  const refresh = useCallback(async () => {
    const next = await window.desktopChannels?.list().catch(() => null);
    if (!active.current) return;
    if (next) setList(next);
    setNow(Date.now());
  }, []);
  useEffect(() => {
    active.current = true;
    void refresh();
    const timer = window.setInterval(() => {
      void refresh();
    }, CHANNEL_ROWS.pollMs);
    return () => {
      active.current = false;
      window.clearInterval(timer);
    };
  }, [refresh]);
  async function close(row: DesktopChannel) {
    setClosing((current) => new Set(current).add(row.channelId));
    const result = await window.desktopChannels
      ?.close(row.sellerNodeId)
      .catch(() => null);
    setClosing((current) => {
      const next = new Set(current);
      next.delete(row.channelId);
      return next;
    });
    if (result?.outcome === CHANNEL_CLOSE_OUTCOME.CLOSED)
      notify(CHANNEL_COPY.closeDone(result.refundedAtomic));
    else if (result?.outcome === CHANNEL_CLOSE_OUTCOME.NO_ANSWER) {
      const wait = minutes(result.withdrawDelaySeconds);
      setNoAnswer((current) => new Map(current).set(row.channelId, wait));
      notify(CHANNEL_COPY.closeNoAnswer(wait));
    } else notify(channelCloseMessage(result ?? null));
    await refresh();
  }
  async function retry(row: DesktopChannel) {
    const started = await window.desktopChannels
      ?.retry(row.sellerNodeId)
      .catch(() => false);
    notify(
      started
        ? CHANNEL_COPY.returning(channelReturnsAtomic(row))
        : CHANNEL_COPY.retryFailed,
    );
    await refresh();
  }
  return { list, now, overlay: { closing, noAnswer }, close, retry };
}

function useSellerFingerprints(rows: readonly DesktopChannel[]) {
  const [fingerprints, setFingerprints] = useState<ReadonlyMap<string, string>>(
    new Map(),
  );
  const key = [...new Set(rows.map((row) => row.sellerNodeId))]
    .sort()
    .join(',');
  useEffect(() => {
    let current = true;
    const nodes = key ? key.split(',') : [];
    void Promise.all(
      nodes.map(async (node): Promise<[string, string]> => [
        node,
        await sellerFingerprintHex(node),
      ]),
    ).then((pairs) => {
      if (current) setFingerprints(new Map(pairs));
    });
    return () => {
      current = false;
    };
  }, [key]);
  return fingerprints;
}

export function useChannelRows(
  notify: (message: string) => void,
  models: readonly AnnouncedModel[],
) {
  const channels = useChannels(notify);
  const shown = visibleChannels(channels.list?.channels ?? [], channels.now);
  const fingerprints = useSellerFingerprints(shown);
  const solLamports = channels.list?.solLamports ?? null;
  const rows = shown.map((channel) => {
    const fingerprint = fingerprints.get(channel.sellerNodeId);
    return {
      channel,
      view: channelView(channel, channels.overlay, solLamports),
      model: fingerprint ? channelModel(fingerprint, models) : null,
      seller: fingerprint ? sellerLabel(fingerprint) : '…',
    };
  });
  return {
    channels,
    shown,
    rows,
    solLamports,
    action: rows.some((row) => channelNeedsAction(row.view)),
    has: (view: ChannelView) => rows.some((row) => row.view === view),
  };
}
