import { IROH_RELAYS } from '@gyblos/config/network';
import {
  REQUEST_TIMING_MARKS,
  type DiagnosticStepCode,
  type RequestTimingRelay,
} from '@gyblos/runtime/constants';
import { currentRequestTimer, timedStep } from '@gyblos/runtime/request-timing';
import { TRANSPORT_ROUTES } from '@gyblos/transport-iroh/constants';
import type { DispatchPath } from '@gyblos/transport-iroh/types';

import { REQUEST_TIMING } from './request-timing-constants';

const NAMED_RELAYS = [REQUEST_TIMING.relays.NA1, REQUEST_TIMING.relays.NA2];

function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

export function relayTimingLabel(
  url: string | null | undefined,
): RequestTimingRelay {
  const origin = url ? originOf(url) : undefined;
  if (origin === undefined) return REQUEST_TIMING.relays.OTHER;
  const index = IROH_RELAYS.urls.findIndex(
    (named) => originOf(named) === origin,
  );
  return NAMED_RELAYS[index] ?? REQUEST_TIMING.relays.OTHER;
}

export function markRequestWinner() {
  currentRequestTimer()?.mark(REQUEST_TIMING_MARKS.WINNER);
}

function observe<T>(read: () => T) {
  try {
    return read();
  } catch {
    return undefined;
  }
}

export function beginPeerTiming(viaHttps: boolean) {
  const timer = currentRequestTimer();
  if (!timer) return;
  const start = observe(() => timer.now());
  if (start === undefined) return;
  const phase = viaHttps
    ? REQUEST_TIMING.phases.CONNECT_HTTPS
    : REQUEST_TIMING.phases.CONNECT_IROH;
  return (code: DiagnosticStepCode) =>
    observe(() => timer.step(phase, code, timer.now() - start));
}

export function markRequestDispatch(path: DispatchPath) {
  const timer = currentRequestTimer();
  if (timer === undefined) return;
  observe(() => {
    timer.route(
      path.route,
      path.route === TRANSPORT_ROUTES.RELAY
        ? relayTimingLabel(path.relayUrl)
        : undefined,
    );
    timer.mark(REQUEST_TIMING_MARKS.DISPATCH);
  });
}

function markRequestFirstByte() {
  currentRequestTimer()?.mark(REQUEST_TIMING_MARKS.FIRST_BYTE);
}

export function markRequestFirstText() {
  markRequestFirstByte();
  currentRequestTimer()?.mark(REQUEST_TIMING_MARKS.FIRST_TEXT);
}

export function firstByteAt(started: number): number {
  markRequestFirstText();
  return Math.floor(performance.now() - started);
}

export function markRequestLastByte(firstSeen: boolean) {
  if (!firstSeen) markRequestFirstByte();
  currentRequestTimer()?.mark(REQUEST_TIMING_MARKS.LAST_BYTE);
}

export function timedOpen<T>(open: () => Promise<T>): Promise<T> {
  return timedStep({ phase: REQUEST_TIMING.phases.CHANNEL_OPEN }, open);
}

export type RpcFetch = (url: string, init?: RequestInit) => Promise<Response>;

export function timedRpcFetch(fetcher: RpcFetch): RpcFetch {
  return async (url, init) => {
    const timer = currentRequestTimer();
    if (timer === undefined) return fetcher(url, init);
    const begin = timer.now();
    try {
      return await fetcher(url, init);
    } finally {
      timer.tally(REQUEST_TIMING.phases.RPC_READ, timer.now() - begin);
    }
  };
}
