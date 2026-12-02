import { writePrivateFile } from '@gyblos/runtime/private-file';

import { GATEWAY_LIMITS, GATEWAY_STATE } from './gateway/constants';

export function gatewayStateFile(path: string, upstreamPort: number) {
  let ready = true;
  let unidentified = false;
  let port: number | undefined;
  let timer: NodeJS.Timeout | undefined;
  let writing: Promise<void> = Promise.resolve();
  function save(listenPort: number) {
    return writePrivateFile(
      path,
      JSON.stringify({
        version: GATEWAY_STATE.version,
        pid: process.pid,
        port: listenPort,
        upstreamPort,
        ready,
        unidentified,
      }),
      GATEWAY_STATE.maxBytes,
    );
  }
  function schedule() {
    if (port === undefined || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      const listenPort = port;
      if (listenPort !== undefined)
        writing = writing.then(() => save(listenPort)).catch(() => undefined);
    }, GATEWAY_LIMITS.stateWriteMs);
  }
  return {
    async start(listenPort: number) {
      port = listenPort;
      writing = save(listenPort);
      await writing;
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
      await writing.catch(() => undefined);
    },
  };
}
