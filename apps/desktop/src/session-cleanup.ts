// Removes only the disposable Chromium session directory during shutdown.
// Cleanup failures are reported without exposing private paths or blocking exit.
import { rmSync } from 'node:fs';

import { DESKTOP } from './constants';

type Remove = (
  directory: string,
  options: { recursive: true; force: true; retryDelay: 0 },
) => void;

const lockCode = (error: unknown) =>
  error instanceof Error &&
  'code' in error &&
  DESKTOP.SESSION_CLEANUP_LOCK_CODES.some((code) => code === error.code);

function pauseSync(ms: number) {
  Atomics.wait(
    new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)),
    0,
    0,
    ms,
  );
}

export function cleanupDesktopSession(
  directory: string,
  report: () => void,
  remove: Remove = rmSync,
  pause: (ms: number) => void = pauseSync,
) {
  for (let attempt = 1; ; attempt++) {
    try {
      if (attempt > 1) pause(DESKTOP.SESSION_CLEANUP_RETRY_MS);
      remove(directory, { recursive: true, force: true, retryDelay: 0 });
      return true;
    } catch (error) {
      if (attempt >= DESKTOP.SESSION_CLEANUP_ATTEMPTS || !lockCode(error)) {
        report();
        return false;
      }
    }
  }
}
