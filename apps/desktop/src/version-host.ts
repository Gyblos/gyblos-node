import { app, ipcMain, type BrowserWindow } from 'electron';

import { DESKTOP_VERSION } from './constants';
import { createDesktopVersion } from './version-model';

export function registerDesktopVersion(window: BrowserWindow) {
  const version = createDesktopVersion(
    {
      contents: window.webContents,
      mainFrame: () => window.webContents.mainFrame,
    },
    app.getVersion(),
  );
  ipcMain.handle(DESKTOP_VERSION.CHANNEL, (event, ...args: unknown[]) => {
    const answer = version.read(event, args);
    if (answer === null) throw new Error('Unsupported version request.');
    return answer;
  });
}
