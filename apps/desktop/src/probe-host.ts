// Starts the isolated utility worker; lifecycle ownership belongs to the probe session.
// No inherited environment, logs or renderer-supplied executable commands cross this boundary.
import { join } from 'node:path';

import { app, ipcMain, utilityProcess, type BrowserWindow } from 'electron';

import { DESKTOP, PROBE_STATUS } from './constants';
import type { ProbeResult } from './probe-model';
import { runProbeSession } from './probe-session';

function probeInUtility(
  directory: string,
  signal: AbortSignal,
): Promise<ProbeResult> {
  return runProbeSession(
    () =>
      utilityProcess.fork(join(directory, 'worker.cjs'), [], {
        env: {},
        stdio: 'ignore',
      }),
    signal,
  );
}

export function registerProbe(
  window: BrowserWindow,
  smoke: boolean,
  controller: AbortController,
  cancelWatchdog: () => void,
  failProbe: () => void,
) {
  if (smoke) window.webContents.on('render-process-gone', failProbe);
  let pending: Promise<ProbeResult> | undefined;
  ipcMain.handle(DESKTOP.CHANNEL, (event) => {
    if (
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame
    )
      throw new Error('Unsupported probe sender.');
    pending ??= probeInUtility(__dirname, controller.signal);
    if (smoke) {
      return pending.then((result) => {
        cancelWatchdog();
        process.stdout.write(`${JSON.stringify(result)}\n`);
        setTimeout(() => {
          app.exit(result.status === PROBE_STATUS.PASSED ? 0 : 1);
        }, DESKTOP.EXIT_DELAY_MS);
        return result;
      });
    }
    return pending;
  });
}
