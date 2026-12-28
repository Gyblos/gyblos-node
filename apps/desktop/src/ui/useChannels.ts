import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { sellerLabel } from '@gyblos/node/catalog-model';

import {
  CHANNEL_CLOSE_OUTCOME,
  type DesktopChannel,
  type DesktopChannelList,
} from '../channels-model';
import { X402_ACTION, type X402Result } from '../x402-model';
import { everyWhileVisible, whenVisible } from './balance-watch';
import { CHANNEL_COPY, channelCloseMessage } from './channel-copy';
import {
  CHANNEL_ROWS,
  channelNeedsAction,
  channelReturnsAtomic,
  channelView,
  openingMessage,
  sellerFingerprintHex,
  visibleChannels,
  type ChannelView,
} from './channel-rows';
import { listDesktopChannels, useListsChannels } from './useOpeningMoney';
import type { X402View } from './useX402';

const minutes = (seconds: number) =>
  Math.ceil((seconds * CHANNEL_ROWS.secondMs) / CHANNEL_ROWS.minuteMs);

function channelScope(state?: X402Result) {
  if (!state?.policy) return null;
  const { policy } = state;
  return JSON.stringify([
    policy.policyId,
    policy.payer,
    policy.network,
    policy.mint,
    state.managed,
    state.canCheckChannels,
    state.summary.available,
  ]);
}

type OpeningNotice = (next: DesktopChannelList | null) => void;

function useChannelList(enabled: boolean, scope: string | null) {
  const [list, setList] = useState<DesktopChannelList | null>(null);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const cycle = useRef(0);
  const sequence = useRef(0);
  const reading = useRef(false);
  const [awaitingNotice, setAwaitingNotice] = useState(false);
  const pendingNotice = useRef<OpeningNotice | null>(null);
  useListsChannels(enabled);
  const refresh = useCallback(async (onCurrent?: OpeningNotice) => {
    const read = ++sequence.current;
    reading.current = true;
    if (onCurrent) {
      pendingNotice.current = onCurrent;
      setAwaitingNotice(true);
    }
    const { list: next, count } = await listDesktopChannels();
    if (read !== sequence.current) return;
    count();
    reading.current = false;
    if (next) setList(next);
    setFailed(!next);
    setNow(Date.now());
    const notice = pendingNotice.current;
    pendingNotice.current = null;
    if (notice) {
      setAwaitingNotice(false);
      notice(next ?? null);
    }
  }, []);
  useLayoutEffect(() => {
    setAwaitingNotice(false);
    setList(null);
    setFailed(false);
    if (!enabled) return;
    const cancel = whenVisible(() => void refresh());
    const stop = everyWhileVisible(CHANNEL_ROWS.pollMs, () => {
      if (!reading.current) void refresh();
    });
    return () => {
      cycle.current++;
      sequence.current++;
      reading.current = false;
      pendingNotice.current = null;
      cancel();
      stop();
    };
  }, [refresh, enabled, scope]);
  return { list, failed, now, cycle, refresh, awaitingNotice };
}

export function useChannels(
  notify: (message: string) => void,
  enabled: boolean,
  buyer?: X402View,
) {
  const scope = channelScope(buyer?.state);
  const { list, failed, now, cycle, refresh, awaitingNotice } = useChannelList(
    enabled,
    scope,
  );
  const [closing, setClosing] = useState<ReadonlySet<string>>(new Set());
  const [noAnswer, setNoAnswer] = useState<ReadonlyMap<string, number>>(
    new Map(),
  );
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
      notify(CHANNEL_COPY.closeDone(result.refundedAtomic, result.refundLost));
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
  async function check(row: DesktopChannel) {
    if (!buyer || !scope || !enabled) return;
    const started = cycle.current;
    const result = await buyer.run({ action: X402_ACTION.REVIEW });
    if (started !== cycle.current || !result || channelScope(result) !== scope)
      return;
    if (
      result.error !== undefined ||
      result.failureReason ||
      result.summary.blocked
    ) {
      notify(CHANNEL_COPY.unavailable);
      return;
    }
    await refresh((next) => notify(openingMessage(row, next?.channels ?? [])));
  }
  return {
    list,
    failed,
    now,
    awaitingNotice,
    overlay: { closing, noAnswer },
    close,
    retry,
    check,
  };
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
  channels: ReturnType<typeof useChannels>,
  buyer?: X402View,
) {
  const [checking, setChecking] = useState<DesktopChannel | null>(null);
  const canCheck =
    !!buyer?.state.policy &&
    !!buyer.state.canCheckChannels &&
    buyer.state.summary.available;
  const checkBusy = buyer?.busy || !!checking || channels.awaitingNotice;
  async function check(channel: DesktopChannel) {
    if (!buyer || !canCheck || checkBusy) return;
    setChecking(channel);
    try {
      await channels.check(channel);
    } finally {
      setChecking(null);
    }
  }
  const shown = visibleChannels(channels.list?.channels ?? [], channels.now);
  const fingerprints = useSellerFingerprints(shown);
  const solLamports = channels.list?.solLamports ?? null;
  const rows = shown.map((channel) => {
    const fingerprint = fingerprints.get(channel.sellerNodeId);
    const view = channelView(channel, channels.overlay, solLamports);
    return {
      channel,
      view,
      needsAction: channelNeedsAction(view, canCheck),
      checking:
        checking?.channelId === channel.channelId &&
        checking.sellerNodeId === channel.sellerNodeId,
      checkBusy,
      check: () => void check(channel),
      seller: fingerprint ? sellerLabel(fingerprint) : '…',
    };
  });
  return {
    channels,
    shown,
    rows,
    solLamports,
    action: rows.some((row) => row.needsAction),
    has: (view: ChannelView) => rows.some((row) => row.view === view),
  };
}
