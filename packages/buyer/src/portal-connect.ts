import { createConnection, type Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

import { LOCALHOST } from '@gyblos/config';

import { PORTAL_CODES, type PortalTiming } from './portal/constants';
import { PROBE_OUTCOMES } from './portal/upstream';

function connect(port: number, timeoutMs: number, signal: AbortSignal) {
  return new Promise<
    Socket | typeof PROBE_OUTCOMES.REFUSED | typeof PROBE_OUTCOMES.ABSENT
  >((resolve) => {
    const socket = createConnection({ host: LOCALHOST, port, signal });
    const timer = setTimeout(() => socket.destroy(), timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.on('error', (error: NodeJS.ErrnoException) => {
      resolve(
        error.code === 'ECONNREFUSED'
          ? PROBE_OUTCOMES.REFUSED
          : PROBE_OUTCOMES.ABSENT,
      );
    });
    socket.once('close', () => {
      clearTimeout(timer);
      resolve(PROBE_OUTCOMES.ABSENT);
    });
  });
}

export async function verifiedPortalSocket(
  port: number,
  timing: PortalTiming,
  signal: AbortSignal,
  verify: () => Promise<boolean>,
) {
  const deadline = performance.now() + timing.refusedHoldMs;
  while (!signal.aborted) {
    const socket = await connect(port, timing.probeMs, signal);
    if (typeof socket !== 'string') {
      const verified = await verify();
      if (verified && !socket.destroyed) return socket;
      socket.destroy();
      return PORTAL_CODES.UPSTREAM_UNVERIFIED;
    }
    if (
      socket !== PROBE_OUTCOMES.REFUSED ||
      performance.now() + timing.refusedRetryMs > deadline
    )
      break;
    await delay(timing.refusedRetryMs, undefined, { signal }).catch(
      () => undefined,
    );
  }
  return PORTAL_CODES.UPSTREAM_UNAVAILABLE;
}
