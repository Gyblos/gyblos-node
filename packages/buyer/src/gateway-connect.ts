import { createConnection, type Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

import { LOCALHOST } from '@gyblos/config';

import { GATEWAY_CODES, type GatewayTiming } from './gateway/constants';
import { PROBE_OUTCOMES, probeUpstream } from './gateway/upstream';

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

export async function verifiedGatewaySocket(
  port: number,
  timing: GatewayTiming,
  signal: AbortSignal,
) {
  const deadline = performance.now() + timing.refusedHoldMs;
  while (!signal.aborted) {
    const socket = await connect(port, timing.probeMs, signal);
    if (typeof socket !== 'string') {
      const outcome = await probeUpstream(port, timing.probeMs);
      if (outcome === PROBE_OUTCOMES.VERIFIED && !socket.destroyed)
        return socket;
      socket.destroy();
      return GATEWAY_CODES.UPSTREAM_UNVERIFIED;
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
  return GATEWAY_CODES.UPSTREAM_UNAVAILABLE;
}
