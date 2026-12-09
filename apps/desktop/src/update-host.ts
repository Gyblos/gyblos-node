// Owns the fixed update bridge; only the main frame may open a validated release page.
import { randomUUID } from 'node:crypto';
import { accessSync, constants as fsConstants } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import {
  app,
  ipcMain,
  shell,
  type BrowserWindow,
  type IpcMainInvokeEvent,
} from 'electron';

import { DESKTOP_UPDATE } from './constants';
import {
  applyDesktopUpdate,
  extractDesktopUpdate,
  runDesktopCommand,
  verifyDesktopBundle,
} from './update-bundle';
import { checkDesktopUpdate, type DesktopUpdate } from './update-check';
import { downloadDesktopUpdate } from './update-download';
import {
  createDesktopInstall,
  type DesktopInstallDeps,
  type DesktopUpdateStatus,
} from './update-install';
import { createDesktopUpdateReader } from './update-session';

const actions: readonly unknown[] = [
  DESKTOP_UPDATE.STATUS,
  DESKTOP_UPDATE.INSTALL,
  DESKTOP_UPDATE.RESTART,
  DESKTOP_UPDATE.OPEN,
];

function readRelease(current: string, signal: AbortSignal) {
  return process.env.GYBLOS_UPDATE_CHECK === '0'
    ? Promise.resolve<DesktopUpdate>({
        current,
        available: null,
        installable: false,
        archive: null,
      })
    : checkDesktopUpdate(
        current,
        process.platform,
        process.arch,
        fetch,
        signal,
      );
}

function installDependencies(signal: AbortSignal): DesktopInstallDeps {
  return {
    inApplications: () =>
      resolve(process.execPath, '..', '..', '..') === DESKTOP_UPDATE.APP_PATH,
    writable: () => {
      try {
        accessSync(DESKTOP_UPDATE.APPLICATIONS, fsConstants.W_OK);
        return true;
      } catch {
        return false;
      }
    },
    stage: async () => {
      const dir = join(
        DESKTOP_UPDATE.APPLICATIONS,
        '.Gyblos-update-' + randomUUID(),
      );
      await mkdir(dir);
      return dir;
    },
    download: async (archive, version, progress) => {
      const dir = await mkdtemp(join(tmpdir(), 'gyblos-update-'));
      try {
        return await downloadDesktopUpdate({
          version,
          archive,
          dir,
          request: fetch,
          signal,
          progress,
        });
      } catch (error) {
        await rm(dir, { recursive: true, force: true });
        throw error;
      }
    },
    extract: (zip, stage) =>
      extractDesktopUpdate(zip, stage, runDesktopCommand).finally(() =>
        rm(dirname(zip), { recursive: true, force: true }),
      ),
    verify: (bundle, version) =>
      verifyDesktopBundle(bundle, version, runDesktopCommand),
    discard: (stage) => rm(stage, { recursive: true, force: true }),
    apply: (bundle, stage) => {
      applyDesktopUpdate({
        pid: process.pid,
        bundle,
        target: DESKTOP_UPDATE.APP_PATH,
        stage,
      }).unref();
    },
  };
}

function senderCheck(
  window: BrowserWindow,
  event: IpcMainInvokeEvent,
  signal: AbortSignal,
) {
  return () => {
    if (
      signal.aborted ||
      window.isDestroyed() ||
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame
    )
      throw new Error('Unsupported update request');
  };
}

async function runAction(
  action: unknown,
  result: DesktopUpdate,
  install: ReturnType<typeof createDesktopInstall>,
  signal: AbortSignal,
) {
  if (action === DESKTOP_UPDATE.INSTALL) {
    if (
      result.available &&
      result.installable &&
      result.archive &&
      !signal.aborted
    )
      void install.start({
        available: result.available,
        archive: result.archive,
      });
  } else if (action === DESKTOP_UPDATE.RESTART) {
    install.restart();
    app.quit();
  } else if (action === DESKTOP_UPDATE.OPEN) {
    if (result.available && !signal.aborted)
      await shell.openExternal(DESKTOP_UPDATE.PAGE + result.available);
  }
}

export function registerDesktopUpdate(
  window: BrowserWindow,
  signal: AbortSignal,
) {
  const current = app.getVersion();
  const read = createDesktopUpdateReader(current, () =>
    readRelease(current, signal),
  );
  const install = createDesktopInstall(installDependencies(signal));
  void read();
  ipcMain.handle(DESKTOP_UPDATE.CHANNEL, async (event, action: unknown) => {
    const validate = senderCheck(window, event, signal);
    validate();
    if (!actions.includes(action)) throw new Error('Unsupported update action');
    const result = await read();
    validate();
    await runAction(action, result, install, signal);
    const status: DesktopUpdateStatus = {
      current: result.current,
      available: result.available,
      installable: result.installable,
      ...install.view(),
    };
    return status;
  });
  signal.addEventListener(
    'abort',
    () => ipcMain.removeHandler(DESKTOP_UPDATE.CHANNEL),
    { once: true },
  );
}
