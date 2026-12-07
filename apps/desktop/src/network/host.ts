import { ipcMain, type BrowserWindow } from 'electron';

import { DESKTOP_NETWORK } from './model';
import { awaitReload, networkHandlers, type networkSelector } from './session';

export function reloadDesktopWindow(window: BrowserWindow) {
  return awaitReload((settle) => {
    if (window.isDestroyed()) {
      settle(true);
      return () => undefined;
    }
    const contents = window.webContents;
    const loaded = () => settle(true);
    const failed = () => settle(false);
    contents.once('did-finish-load', loaded);
    contents.once('did-fail-load', failed);
    contents.once('destroyed', loaded);
    contents.reload();
    return () => {
      contents.off('did-finish-load', loaded);
      contents.off('did-fail-load', failed);
      contents.off('destroyed', loaded);
    };
  }, DESKTOP_NETWORK.RELOAD_MS);
}

export function registerDesktopNetwork(
  window: BrowserWindow,
  selector: ReturnType<typeof networkSelector>,
) {
  const handlers = networkHandlers(
    selector,
    (event) =>
      !window.isDestroyed() &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame,
  );
  ipcMain.handle(DESKTOP_NETWORK.CURRENT_CHANNEL, (event, ...args: unknown[]) =>
    handlers.current(event, args),
  );
  ipcMain.handle(DESKTOP_NETWORK.SELECT_CHANNEL, (event, ...args: unknown[]) =>
    handlers.select(event, args),
  );
}
