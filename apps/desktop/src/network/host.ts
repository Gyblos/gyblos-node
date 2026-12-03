import { ipcMain, type BrowserWindow } from 'electron';

import { DESKTOP_NETWORK } from './model';
import { networkHandlers, type networkSelector } from './session';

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
