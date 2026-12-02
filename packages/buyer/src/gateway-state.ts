import { writePrivateFile } from '@gyblos/runtime/private-file';

import { GATEWAY_LIMITS, GATEWAY_STATE } from './gateway/constants';

export function gatewayStateFile(path: string, upstreamPort: number) {
  let ready = true;
  let draining = false;
  let inFlight = 0;
  let dirty = false;
  let unidentified = false;
  let port: number | undefined;
  let timer: NodeJS.Timeout | undefined;
  let writing: Promise<void> | undefined;
  function save(listenPort: number) {
    return writePrivateFile(
      path,
      JSON.stringify({
        version: GATEWAY_STATE.version,
        pid: process.pid,
        port: listenPort,
        upstreamPort,
        ready: ready && !draining,
        inFlight,
        draining,
        unidentified,
      }),
      GATEWAY_STATE.maxBytes,
    );
  }
  function schedule() {
    dirty = true;
    if (port === undefined || timer || writing) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (port === undefined) return;
      dirty = false;
      writing = save(port)
        .catch(() => undefined)
        .finally(() => {
          writing = undefined;
          if (dirty) schedule();
        });
    }, GATEWAY_LIMITS.stateWriteMs);
  }
  return {
    async start(listenPort: number) {
      port = listenPort;
      dirty = false;
      writing = save(listenPort);
      try {
        await writing;
      } finally {
        writing = undefined;
      }
      if (dirty) schedule();
    },
    activity(value: number, stopping: boolean) {
      inFlight = value;
      draining = stopping;
      schedule();
    },
    verified(value: boolean) {
      if (value === ready) return;
      ready = value;
      schedule();
    },
    unidentified() {
      if (unidentified) return false;
      unidentified = true;
      schedule();
      return true;
    },
    async stop() {
      port = undefined;
      clearTimeout(timer);
      await writing?.catch(() => undefined);
    },
  };
}
