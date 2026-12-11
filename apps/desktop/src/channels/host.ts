import { ipcMain, type BrowserWindow } from 'electron';

import type { HomeEnvironment } from '@gyblos/config/home';
import { buyerSolBalance, localFundingRole } from '@gyblos/node/buyer-funding';
import type { BuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { DESKTOP_CHANNELS } from '../channels-model';
import { desktopDiagnostics } from '../desktop-diagnostics';
import {
  CHANNEL_LIST_CODES,
  CHANNEL_LIST_DIAGNOSTICS,
  CHANNEL_LIST_PHASES,
} from './constants';
import { channelListHandlers } from './handlers';
import { desktopChannelList } from './list';

async function solLamports(
  environment: HomeEnvironment,
  policy: BuyerApiPolicy | null,
) {
  if (!policy) return null;
  const role = await localFundingRole(environment, policy);
  return role ? buyerSolBalance(policy.payer, role.rpcUrl, policy.mint) : null;
}
export function registerDesktopChannels(options: {
  window: BrowserWindow;
  environment: HomeEnvironment;
  sink: DiagnosticSink | undefined;
  policy(): BuyerApiPolicy | null;
}) {
  const { window, environment } = options;
  const diagnostics = desktopDiagnostics({
    component: CHANNEL_LIST_DIAGNOSTICS.component,
    operation: CHANNEL_LIST_DIAGNOSTICS.operation,
    phases: Object.values(CHANNEL_LIST_PHASES),
    codes: Object.values(CHANNEL_LIST_CODES),
    sink: options.sink,
  });
  const handlers = channelListHandlers({
    accepts: (event) =>
      !window.isDestroyed() &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame,
    list: () =>
      desktopChannelList({
        environment,
        now: Date.now,
        solLamports: () => solLamports(environment, options.policy()),
      }),
    failed: (phase) =>
      diagnostics(
        phase,
        CHANNEL_LIST_CODES.LIST_FAILED,
        CHANNEL_LIST_DIAGNOSTICS.level,
      ),
  });
  ipcMain.handle(DESKTOP_CHANNELS.LIST_CHANNEL, (event, ...args: unknown[]) =>
    handlers.list(event, args),
  );
  return () => {
    ipcMain.removeHandler(DESKTOP_CHANNELS.LIST_CHANNEL);
  };
}
