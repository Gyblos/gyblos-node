import { clipboard, ipcMain, type BrowserWindow } from 'electron';

import {
  createRemoteAccessHandlers,
  missingRemoteSupervision,
} from './remote-access-handlers';
import { REMOTE_ACCESS } from './remote-access-model';

export function registerRemoteAccess(window: BrowserWindow) {
  const host = createRemoteAccessHandlers({
    supervision: missingRemoteSupervision(),
    owner: {
      contents: window.webContents,
      mainFrame: () => window.webContents.mainFrame,
      destroyed: () => window.isDestroyed(),
    },
    copy: (value) => clipboard.writeText(value),
  });
  ipcMain.handle(REMOTE_ACCESS.CHANNEL, (event, ...args: unknown[]) =>
    host.run(event, args),
  );
  return {
    close() {
      host.close();
      ipcMain.removeHandler(REMOTE_ACCESS.CHANNEL);
    },
  };
}
