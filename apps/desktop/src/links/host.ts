import { app, ipcMain, shell, type BrowserWindow } from 'electron';

import type { SolanaNetwork } from '@gyblos/config/network';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { desktopDiagnostics } from '../desktop-diagnostics';
import { DESKTOP_LINK_DIAGNOSTICS } from './constants';
import { desktopLinkHandlers } from './handlers';
import { DESKTOP_LINKS } from './model';

export function registerDesktopLinks(
  window: BrowserWindow,
  signal: AbortSignal,
  sink: DiagnosticSink | undefined,
  network: () => SolanaNetwork,
) {
  const diagnostics = desktopDiagnostics({
    component: DESKTOP_LINK_DIAGNOSTICS.component,
    operation: DESKTOP_LINK_DIAGNOSTICS.operation,
    phases: Object.values(DESKTOP_LINK_DIAGNOSTICS.phases),
    codes: [DESKTOP_LINK_DIAGNOSTICS.code],
    sink,
  });
  const handlers = desktopLinkHandlers({
    accepts: (event) =>
      !signal.aborted &&
      !window.isDestroyed() &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame,
    version: () => app.getVersion(),
    network,
    open: (url) => shell.openExternal(url),
    failed: (phase) =>
      diagnostics(
        phase,
        DESKTOP_LINK_DIAGNOSTICS.code,
        DESKTOP_LINK_DIAGNOSTICS.level,
      ),
  });
  ipcMain.handle(DESKTOP_LINKS.OPEN_CHANNEL, (event, ...args: unknown[]) =>
    handlers.open(event, args),
  );
  ipcMain.handle(
    DESKTOP_LINKS.REPORT_BUG_CHANNEL,
    (event, ...args: unknown[]) => handlers.reportBug(event, args),
  );
  signal.addEventListener(
    'abort',
    () => {
      ipcMain.removeHandler(DESKTOP_LINKS.OPEN_CHANNEL);
      ipcMain.removeHandler(DESKTOP_LINKS.REPORT_BUG_CHANNEL);
    },
    { once: true },
  );
}
