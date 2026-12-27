import { join } from 'node:path';

import {
  ipcMain,
  utilityProcess,
  type BrowserWindow,
  type IpcMainInvokeEvent,
} from 'electron';

import { BUYER_SIDECAR, BUYER_SIDECAR_EXIT } from '@gyblos/protocol/buyer-api';

import {
  DESKTOP_PROMO,
  parsePromoRequest,
  parsePromoTerms,
  PROMO_REASON,
  promoState,
  type PromoOutcome,
  type PromoState,
} from './promo-model';
import { DESKTOP_X402 } from './x402/constants';

const CHANNELS = [DESKTOP_PROMO.STATUS_CHANNEL, DESKTOP_PROMO.SET_CHANNEL];

export function registerDesktopPromo({
  authorized,
  window,
  directory,
  profile,
  environment,
}: {
  authorized(): boolean;
  window: BrowserWindow;
  directory: string;
  profile: string;
  environment: NodeJS.ProcessEnv;
}) {
  const accepts = (event: IpcMainInvokeEvent) =>
    authorized() &&
    !window.isDestroyed() &&
    event.sender === window.webContents &&
    event.senderFrame === window.webContents.mainFrame;
  const run = (args: string[], code?: string | null) =>
    new Promise<{ status: number; output: string; timedOut: boolean }>(
      (resolve) => {
        let output = '';
        let ended = false;
        let status: number | null = null;
        let settled = false;
        let timedOut = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = () => {
          if (settled || status === null || !ended) return;
          settled = true;
          clearTimeout(timer);
          resolve({ status, output, timedOut });
        };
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
          const room =
            DESKTOP_PROMO.MAX_OUTPUT_BYTES - Buffer.byteLength(output);
          if (room > 0) output += chunk.subarray(0, room).toString('utf8');
        });
        if (child.stdout)
          child.stdout.once('end', () => {
            ended = true;
            finish();
          });
        else ended = true;
        timer = setTimeout(() => {
          child.kill();
          timedOut = true;
          status = 1;
          output = '';
          ended = true;
          finish();
        }, DESKTOP_PROMO.SETTLE_MS);
        child.once('exit', (code) => {
          status = code ?? 1;
          finish();
        });
        if (code === undefined) return;
        child.once('spawn', () => {
          try {
            child.postMessage({ code });
          } catch {
            timedOut = true;
            status = 1;
            output = '';
            ended = true;
            finish();
          }
        });
      },
    );
  const read = async (): Promise<PromoState | null> => {
    const { status, output } = await run([BUYER_SIDECAR.PROMO_STATUS]);
    if (status !== 0) return null;
    try {
      return promoState(parsePromoTerms(JSON.parse(output)), Date.now());
    } catch {
      return null;
    }
  };
  let pending: Promise<PromoState | null> | null = null;
  const current = () => {
    pending ??= read().finally(() => {
      pending = null;
    });
    return pending;
  };
  ipcMain.handle(DESKTOP_PROMO.STATUS_CHANNEL, (event) => {
    if (!accepts(event)) return null;
    return current();
  });
  ipcMain.handle(
    DESKTOP_PROMO.SET_CHANNEL,
    async (event, ...args: unknown[]): Promise<PromoOutcome | null> => {
      if (!accepts(event)) return null;
      const request = parsePromoRequest(args[0]);
      if (!request) return { ok: false, reason: PROMO_REASON.REJECTED };
      const saved = await run([BUYER_SIDECAR.SET_PROMO], request.code);
      if (saved.status === BUYER_SIDECAR_EXIT.PROMO_NOT_INITIALIZED)
        return { ok: false, reason: PROMO_REASON.NOT_INITIALIZED };
      if (saved.status !== 0)
        return { ok: false, reason: PROMO_REASON.REJECTED };
      const state = await current();
      return state === null
        ? { ok: false, reason: PROMO_REASON.UNAVAILABLE }
        : { ok: true, state };
    },
  );
  return () => {
    for (const channel of CHANNELS) ipcMain.removeHandler(channel);
  };
}
