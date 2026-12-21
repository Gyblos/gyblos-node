// File pickers belong to the host; renderer startup never chooses or exports a wallet.
import {
  app,
  dialog,
  ipcMain,
  safeStorage,
  shell,
  type BrowserWindow,
} from 'electron';

import type { HomeEnvironment } from '@gyblos/config/home';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { desktopOnboardingStore } from '../onboarding-store';
import { writeClipboardText } from '../secret-clipboard-electron';
import {
  BACKUP_FLOW,
  BACKUP_LOCATION_ACTION,
  type BackupLocationAction,
} from './backup-flow-model';
import { createBackupLocation } from './backup-location';
import { WALLET, WALLET_PRIVATE_KEY, WALLET_STATUS } from './constants';
import { walletFailure } from './diagnostics';
import { createWalletHandlers } from './handlers';
import { fundingAllowed } from './model';
import { walletProtection } from './protection';
import { createDesktopWalletSession } from './session';
import { WALLET_SETTINGS } from './settings-model';
import { unlockMarkedWallet } from './startup';

const RECOVERY_FILE_FILTERS = [
  { name: 'Gyblos recovery file', extensions: ['json'] },
];
function documentsFolder() {
  try {
    return app.getPath('documents');
  } catch {
    return app.getPath('home');
  }
}
function recoveryFileLocation(window: BrowserWindow) {
  return createBackupLocation(
    documentsFolder(),
    app.getPath('home'),
    async (defaultPath) => {
      const result = await dialog.showSaveDialog(window, {
        title: 'Save recovery file',
        defaultPath,
        filters: RECOVERY_FILE_FILTERS,
      });
      return result.canceled ? null : (result.filePath ?? null);
    },
  );
}
function hostActions(
  window: BrowserWindow,
  signal: AbortSignal,
  location: ReturnType<typeof createBackupLocation>,
) {
  return {
    location: async (action: BackupLocationAction) =>
      action === BACKUP_LOCATION_ACTION.CHANGE
        ? location.change()
        : location.view(),
    guide: async () => {
      if (!signal.aborted && !window.isDestroyed())
        await shell.openExternal(WALLET.GUIDE_URL);
    },
    confirmPrivateKey: () => confirmPrivateKey(window, signal),
  };
}
async function confirmPrivateKey(window: BrowserWindow, signal: AbortSignal) {
  if (signal.aborted || window.isDestroyed()) return false;
  const result = await dialog.showMessageBox(window, {
    type: 'warning',
    title: WALLET_PRIVATE_KEY.CONFIRM_TITLE,
    message: WALLET_PRIVATE_KEY.CONFIRM_TITLE,
    detail: WALLET_PRIVATE_KEY.WARNING,
    buttons: [WALLET_PRIVATE_KEY.CANCEL, WALLET_PRIVATE_KEY.ACCEPT],
    defaultId: 0,
    cancelId: 0,
  });
  return result.response === 1 && !signal.aborted && !window.isDestroyed();
}
function walletDialogs(
  window: BrowserWindow,
  location: ReturnType<typeof createBackupLocation>,
) {
  return {
    async approve() {
      const result = await dialog.showMessageBox(window, {
        type: 'question',
        title: 'Recovery file',
        message: 'Save or open your recovery file?',
        detail:
          'Keep the file and the recovery password safe. Gyblos cannot reset the recovery password.',
        buttons: ['Cancel', 'Continue'],
        defaultId: 0,
        cancelId: 0,
      });
      return result.response === 1;
    },
    save: async () => location.target(),
    saved: (path: string) => location.saved(path),
    async select() {
      const result = await dialog.showOpenDialog(window, {
        title: 'Open recovery file',
        properties: ['openFile'],
        filters: RECOVERY_FILE_FILTERS,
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
    title: 'Gyblos wallet',
    message: 'Set up or open your wallet on this computer?',
    detail:
      'Its key stays on this computer, encrypted by your system keychain. Your computer may ask you to confirm. On macOS, “Gyblos Safe Storage” uses your Mac password: enter it only in the system dialog, never in Gyblos. You can cancel and keep using free models. This does not authorize a payment.',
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
function registerPrivateKey(
  handlers: Pick<
    ReturnType<typeof createWalletHandlers>,
    'privateKey' | 'copyPrivateKey'
  >,
) {
  ipcMain.handle(WALLET.PRIVATE_KEY_CHANNEL, (event, ...args: unknown[]) =>
    handlers.privateKey(event, args),
  );
  ipcMain.handle(WALLET.COPY_PRIVATE_KEY_CHANNEL, (event, ...args: unknown[]) =>
    handlers.copyPrivateKey(event, args),
  );
}
function walletChanged(
  window: BrowserWindow,
  listeners: Set<() => Promise<unknown>>,
) {
  return async () => {
    if (!window.isDestroyed())
      window.webContents.mainFrame.send(WALLET_SETTINGS.CHANGED_CHANNEL);
    await Promise.all([...listeners].map((listener) => listener()));
  };
}
function unlockStartupWallet(
  session: { unlockExisting(): Promise<unknown> } | null,
  buyer?: HomeEnvironment,
) {
  const profile = buyer?.GYBLOS_HOME;
  if (session && profile)
    void unlockMarkedWallet(session, () =>
      desktopOnboardingStore(profile).read(),
    );
}
function registerWalletChannels(
  handlers: ReturnType<typeof createWalletHandlers>,
) {
  ipcMain.handle(
    WALLET_SETTINGS.PRESENCE_CHANNEL,
    (event, ...args: unknown[]) => handlers.presence(event, args),
  );
  ipcMain.handle(WALLET_SETTINGS.UNLOCK_CHANNEL, (event, ...args: unknown[]) =>
    handlers.activate(event, args, true),
  );
  ipcMain.handle(WALLET_SETTINGS.CHOOSE_CHANNEL, (event, ...args: unknown[]) =>
    handlers.choose(event, args),
  );
  ipcMain.handle(WALLET_SETTINGS.DISCARD_CHANNEL, (event, ...args: unknown[]) =>
    handlers.discard(event, args),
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
  ipcMain.handle(BACKUP_FLOW.LOCATION_CHANNEL, (event, ...args: unknown[]) =>
    handlers.location(event, args),
  );
}

export function registerDesktopWallet(
  window: BrowserWindow,
  root: string,
  smoke: boolean,
  signal: AbortSignal,
  buyer?: HomeEnvironment,
  sink?: DiagnosticSink,
  recoveryOnly = false,
) {
  const listeners = new Set<() => Promise<unknown>>();
  const location = recoveryFileLocation(window);
  const session = smoke
    ? null
    : createDesktopWalletSession(
        root,
        walletProtection(process.platform, safeStorage),
        walletDialogs(window, location),
        signal,
        () => approveWalletAccess(window, signal),
        {
          ...(buyer && { buyer }),
          changed: walletChanged(window, listeners),
        },
        walletFailure(sink),
      );
  unlockStartupWallet(session, buyer);
  const handlers = createWalletHandlers(
    session,
    {
      contents: window.webContents,
      mainFrame: () => window.webContents.mainFrame,
      destroyed: () => window.isDestroyed(),
    },
    writeClipboardText,
    hostActions(window, signal, location),
  );
  registerWalletChannels(handlers);
  if (!recoveryOnly) registerPrivateKey(handlers);
  ipcMain.handle(WALLET.GUIDE_CHANNEL, (event, ...args: unknown[]) =>
    handlers.guide(event, args),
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
