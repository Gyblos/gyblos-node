import { ipcMain, type BrowserWindow } from 'electron';

import { SECRET_CLIPBOARD } from './constants';
import { releaseClipboardSecret } from './secret-clipboard-electron';

export function registerDesktopSecrets(window: BrowserWindow) {
  ipcMain.handle(SECRET_CLIPBOARD.RELEASE_CHANNEL, async (event) => {
    if (
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame
    )
      throw new Error('Unsupported secret clipboard sender.');
    await releaseClipboardSecret();
  });
}
