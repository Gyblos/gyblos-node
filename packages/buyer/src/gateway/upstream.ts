import { request } from 'node:http';

import { LOCALHOST } from '@gyblos/config';

import { GATEWAY_PROBE } from './constants';

export const loopbackHost = (port: number) => `${LOCALHOST}:${port}`;

export const PROBE_OUTCOMES = {
  VERIFIED: 'verified',
  REFUSED: 'refused',
  ABSENT: 'absent',
  UNVERIFIED: 'unverified',
} as const;
export type ProbeOutcome = (typeof PROBE_OUTCOMES)[keyof typeof PROBE_OUTCOMES];

function demandsKey(
  status: number | undefined,
  scheme: string | undefined,
  body: Buffer,
) {
  if (
    status !== GATEWAY_PROBE.expectedStatus ||
    scheme !== GATEWAY_PROBE.expectedScheme
  )
    return false;
  try {
    const parsed: unknown = JSON.parse(body.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || !('error' in parsed))
      return false;
    const error: unknown = parsed.error;
    return (
      !!error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === GATEWAY_PROBE.expectedCode
    );
  } catch {
    return false;
  }
}

export function probeUpstream(
  port: number,
  timeoutMs: number,
): Promise<ProbeOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    let connected = false;
    const outgoing = request({
      host: LOCALHOST,
      port,
      method: GATEWAY_PROBE.method,
      path: GATEWAY_PROBE.path,
      agent: false,
      headers: { host: loopbackHost(port) },
    });
    const finish = (outcome: ProbeOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      outgoing.destroy();
      resolve(outcome);
    };
    const timer = setTimeout(
      () =>
        finish(connected ? PROBE_OUTCOMES.UNVERIFIED : PROBE_OUTCOMES.ABSENT),
      timeoutMs,
    );
    outgoing.once('socket', (socket) =>
      socket.once('connect', () => {
        connected = true;
      }),
    );
    outgoing.once('error', (error: NodeJS.ErrnoException) =>
      finish(
        connected
          ? PROBE_OUTCOMES.UNVERIFIED
          : error.code === 'ECONNREFUSED'
            ? PROBE_OUTCOMES.REFUSED
            : PROBE_OUTCOMES.ABSENT,
      ),
    );
    outgoing.once('response', (incoming) => {
      const chunks: Buffer[] = [];
      let size = 0;
      incoming.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > GATEWAY_PROBE.maxBodyBytes)
          finish(PROBE_OUTCOMES.UNVERIFIED);
        else chunks.push(chunk);
      });
      incoming.once('error', () => finish(PROBE_OUTCOMES.UNVERIFIED));
      incoming.once('end', () =>
        finish(
          demandsKey(
            incoming.statusCode,
            incoming.headers['www-authenticate'],
            Buffer.concat(chunks),
          )
            ? PROBE_OUTCOMES.VERIFIED
            : PROBE_OUTCOMES.UNVERIFIED,
        ),
      );
    });
    outgoing.end();
  });
}

const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });

export async function probeWhileRefused(
  port: number,
  timing: { probeMs: number; refusedHoldMs: number; refusedRetryMs: number },
  signal?: AbortSignal,
): Promise<ProbeOutcome> {
  const deadline = performance.now() + timing.refusedHoldMs;
  for (;;) {
    const outcome = await probeUpstream(port, timing.probeMs);
    if (
      outcome !== PROBE_OUTCOMES.REFUSED ||
      signal?.aborted ||
      performance.now() + timing.refusedRetryMs > deadline
    )
      return outcome;
    await pause(timing.refusedRetryMs, signal);
    if (signal?.aborted) return outcome;
  }
}
