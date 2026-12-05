import { join } from 'node:path';

import {
  ipcMain,
  utilityProcess,
  type BrowserWindow,
  type IpcMainInvokeEvent,
} from 'electron';

import type { HomeEnvironment } from '@gyblos/config/home';
import { BUYER_SIDECAR } from '@gyblos/protocol/buyer-api';

import {
  DESKTOP_PROMO,
  parsePromoRequest,
  parsePromoState,
  type PromoState,
} from './promo-model';
import { DESKTOP_X402 } from './x402/constants';

const CHANNELS = [DESKTOP_PROMO.STATUS_CHANNEL, DESKTOP_PROMO.SET_CHANNEL];

export function registerDesktopPromo({
  window,
  directory,
  profile,
  environment,
}: {
  window: BrowserWindow;
  directory: string;
  profile: string;
  environment: HomeEnvironment;
}) {
  const accepts = (event: IpcMainInvokeEvent) =>
    !window.isDestroyed() &&
    event.sender === window.webContents &&
    event.senderFrame === window.webContents.mainFrame;
  const run = (args: string[]) =>
    new Promise<{ status: number; output: string }>((resolve) => {
      let output = '';
      const child = utilityProcess.fork(
        join(directory, DESKTOP_X402.SERVICE_FILE),
        args,
        {
          cwd: profile,
          stdio: ['ignore', 'pipe', 'ignore'],
          env: environment,
        },
      );
      child.stdout?.on('data', (chunk: Buffer) => {
        if (output.length < DESKTOP_PROMO.MAX_OUTPUT_BYTES)
          output += chunk.toString('utf8');
      });
      const timeout = setTimeout(() => {
        child.kill();
        resolve({ status: 1, output: '' });
      }, DESKTOP_PROMO.SETTLE_MS);
      child.once('exit', (status) => {
        clearTimeout(timeout);
        resolve({ status: status ?? 1, output });
      });
    });
  const currentState = async (): Promise<PromoState> => {
    const { status, output } = await run([BUYER_SIDECAR.PROMO_STATUS]);
    if (status !== 0) return null;
    try {
      return parsePromoState(JSON.parse(output));
    } catch {
      return null;
    }
  };
  ipcMain.handle(DESKTOP_PROMO.STATUS_CHANNEL, (event) => {
    if (!accepts(event)) return null;
    return currentState();
  });
  ipcMain.handle(
    DESKTOP_PROMO.SET_CHANNEL,
    async (event, ...args: unknown[]) => {
      if (!accepts(event)) return null;
      const request = parsePromoRequest(args[0]);
      if (!request) return null;
      const saved = await run([
        BUYER_SIDECAR.SET_PROMO,
        request.code ?? 'null',
      ]);
      if (saved.status !== 0) return null;
      return currentState();
    },
  );
  return () => {
    for (const channel of CHANNELS) ipcMain.removeHandler(channel);
  };
}
