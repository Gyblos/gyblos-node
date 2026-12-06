// Wires explicit protected-wallet access to authenticated IPC and native approval.
// File pickers belong to the host; renderer startup never chooses or exports a wallet.
import {
  clipboard,
  dialog,
  ipcMain,
  safeStorage,
  type BrowserWindow,
} from 'electron';

import type { HomeEnvironment } from '@gyblos/config/home';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { BACKUP_FLOW } from './backup-flow-model';
import { WALLET, WALLET_STATUS } from './constants';
import { walletFailure } from './diagnostics';
import { createWalletHandlers } from './handlers';
import { fundingAllowed } from './model';
import { walletProtection } from './protection';
import { createDesktopWalletSession } from './session';
import { WALLET_SETTINGS } from './settings-model';

function walletDialogs(window: BrowserWindow) {
  return {
    async approve() {
      const result = await dialog.showMessageBox(window, {
        type: 'question',
        title: 'Wallet backup',
        message: 'Save or verify your encrypted backup?',
        detail: 'Keep the file and password safe. Gyblos cannot recover them.',
        buttons: ['Cancel', 'Continue'],
        defaultId: 0,
        cancelId: 0,
      });
      return result.response === 1;
    },
    async save() {
      const result = await dialog.showSaveDialog(window, {
        title: 'Save encrypted wallet backup',
        defaultPath: BACKUP_FLOW.FILENAME,
        filters: [{ name: 'Gyblos encrypted backup', extensions: ['json'] }],
      });
      return result.canceled ? null : (result.filePath ?? null);
    },
    async select() {
      const result = await dialog.showOpenDialog(window, {
        title: 'Choose encrypted wallet backup',
        properties: ['openFile'],
        filters: [{ name: 'Gyblos encrypted backup', extensions: ['json'] }],
      });
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
  };
}
async function approveWalletAccess(window: BrowserWindow, signal: AbortSignal) {
  if (signal.aborted || window.isDestroyed()) return false;
  const frame = window.webContents.mainFrame;
  const result = await dialog.showMessageBox(window, {
    type: 'info',
    title: 'Protected wallet',
    message: 'Set up or unlock your wallet on this device?',
    detail:
      'Gyblos stores this wallet encrypted on your device. Your operating system may ask to unlock its secure storage. On macOS, “Gyblos Safe Storage” uses your Mac password: enter it only in the system dialog, never in Gyblos. You can cancel and keep using free models. This does not authorize a payment.',
    buttons: ['Cancel', 'Continue'],
    defaultId: 0,
    cancelId: 0,
  });
  return (
    result.response === 1 &&
    !signal.aborted &&
    !window.isDestroyed() &&
    window.webContents.mainFrame === frame
  );
}
export function registerDesktopWallet(
  window: BrowserWindow,
  root: string,
  smoke: boolean,
  signal: AbortSignal,
  buyer?: HomeEnvironment,
  sink?: DiagnosticSink,
) {
  const listeners = new Set<() => Promise<unknown>>();
  const session = smoke
    ? null
    : createDesktopWalletSession(
        root,
        walletProtection(process.platform, safeStorage),
        walletDialogs(window),
        signal,
        () => approveWalletAccess(window, signal),
        {
          ...(buyer && { buyer }),
          changed: () =>
            Promise.all([...listeners].map((listener) => listener())),
        },
        walletFailure(sink),
      );
  const handlers = createWalletHandlers(
    session,
    {
      contents: window.webContents,
      mainFrame: () => window.webContents.mainFrame,
      destroyed: () => window.isDestroyed(),
    },
    (text) => clipboard.writeText(text),
  );
  ipcMain.handle(WALLET.CHANNEL, (event, ...args: unknown[]) =>
    handlers.summary(event, args),
  );
  ipcMain.handle(
    WALLET_SETTINGS.ACTIVATE_CHANNEL,
    (event, ...args: unknown[]) => handlers.activate(event, args),
  );
  ipcMain.handle(
    WALLET_SETTINGS.COLLECTION_CHANNEL,
    (event, ...args: unknown[]) => handlers.collection(event, args),
  );
  ipcMain.handle(WALLET_SETTINGS.CHANNEL, (event, ...args: unknown[]) =>
    handlers.manage(event, args),
  );
  ipcMain.handle(WALLET.COPY_CHANNEL, (event, ...args: unknown[]) =>
    handlers.copy(event, args),
  );
  ipcMain.handle(BACKUP_FLOW.CHANNEL, (event, ...args: unknown[]) =>
    handlers.backup(event, args),
  );
  return {
    settled: () => session?.settled() ?? Promise.resolve(),
    async active() {
      const wallet = await session?.summary();
      return wallet?.status === WALLET_STATUS.READY ? wallet.address : null;
    },
    payingKey: (address: string) =>
      session?.payingKey(address) ?? Promise.resolve(null),
    fundable: (payer: string) =>
      !!session && fundingAllowed(session.snapshot(), payer),
    onChange(listener: () => Promise<unknown>) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
