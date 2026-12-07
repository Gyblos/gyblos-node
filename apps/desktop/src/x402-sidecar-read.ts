import type { UtilityProcess } from 'electron';

import { DESKTOP_X402 } from './x402/constants';

export function readSidecarJson(reader: UtilityProcess) {
  return new Promise<unknown>((resolve) => {
    let text = '';
    let status: number | null = null;
    let ended = !reader.stdout;
    const finish = () => {
      if (status === null || !ended) return;
      clearTimeout(timeout);
      try {
        resolve(status === 0 ? JSON.parse(text) : undefined);
      } catch {
        resolve(undefined);
      }
    };
    const timeout = setTimeout(() => {
      reader.kill();
      text = '';
      status = 1;
      ended = true;
      finish();
    }, DESKTOP_X402.START_MS);
    reader.stdout?.on('data', (chunk: Buffer) => {
      const room = DESKTOP_X402.SETTINGS_BYTES - Buffer.byteLength(text);
      if (room > 0) text += chunk.subarray(0, room).toString('utf8');
    });
    reader.stdout?.once('end', () => {
      ended = true;
      finish();
    });
    reader.once('exit', (code) => {
      status ??= code;
      finish();
    });
  });
}
