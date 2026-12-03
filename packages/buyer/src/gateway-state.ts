import { randomUUID } from 'node:crypto';

import { writePrivateFile } from '@gyblos/runtime/private-file';

import type { GatewayKeyEvidenceSnapshot } from './gateway-evidence';
import { GATEWAY_LIMITS, GATEWAY_STATE } from './gateway/constants';

export function gatewayStateFile(
  path: string,
  upstreamPort: number,
  keys: () => GatewayKeyEvidenceSnapshot,
  failed?: () => void,
) {
  const instance = randomUUID();
  let sequence = 0;
  let degraded = false;
  let ready = true;
  let draining = false;
  let inFlight = 0;
  let unidentified = false;
  let port: number | undefined;
  let timer: NodeJS.Timeout | undefined;
  let writing: Promise<void> | undefined;
  function save(listenPort: number) {
    return writePrivateFile(
      path,
      JSON.stringify({
        version: GATEWAY_STATE.version,
        instance,
        sequence: ++sequence,
        writtenAt: Date.now(),
        pid: process.pid,
        port: listenPort,
        upstreamPort,
        ready: ready && !draining,
        inFlight,
        draining,
        unidentified,
        keys: keys(),
      }),
      GATEWAY_STATE.maxBytes,
    );
  }
  function schedule() {
    if (port === undefined || timer || writing) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (port === undefined) return;
      writing = save(port)
        .then(() => {
          degraded = false;
        })
        .catch(() => {
          if (!degraded) failed?.();
          degraded = true;
        })
        .finally(() => {
          writing = undefined;
          schedule();
        });
    }, GATEWAY_LIMITS.stateWriteMs);
  }
  return {
    async start(listenPort: number) {
      await save(listenPort);
      port = listenPort;
      schedule();
    },
    activity(value: number, stopping: boolean) {
      inFlight = value;
      draining = stopping;
    },
    verified(value: boolean) {
      ready = value;
    },
    unidentified() {
      if (unidentified) return false;
      unidentified = true;
      return true;
    },
    async stop() {
      port = undefined;
      clearTimeout(timer);
      await writing?.catch(() => undefined);
    },
  };
}
