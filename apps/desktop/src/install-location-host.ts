import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { app, ipcMain, shell, type BrowserWindow } from 'electron';

import { INSTALL_LOCATION } from './constants';
import {
  installLocationPrompt,
  parseInstallRun,
  runInstallLocation,
  type ApplicationsCopy,
  type InstallLocationDeps,
} from './install-location';

const execute = promisify(execFile);
const BUNDLE_EXECUTABLE = /^(.+\.app)\/Contents\/MacOS\/[^/]+$/;

async function commandOutput(
  file: string,
  args: string[],
): Promise<string | null> {
  try {
    const { stdout } = await execute(file, args, {
      encoding: 'utf8',
      timeout: INSTALL_LOCATION.COMMAND_TIMEOUT_MS,
    });
    return stdout;
  } catch {
    return null;
  }
}

async function plistValue(bundle: string, key: string): Promise<string | null> {
  const output = await commandOutput(INSTALL_LOCATION.PLUTIL, [
    '-extract',
    key,
    'raw',
    '-o',
    '-',
    join(bundle, 'Contents', 'Info.plist'),
  ]);
  const value = output?.trim();
  return value ? value : null;
}

function runningCommands(): Promise<string | null> {
  return commandOutput(INSTALL_LOCATION.PS, ['-axo', 'command=']);
}

function bundlePath(): string | null {
  if (!app.isPackaged || process.platform !== 'darwin') return null;
  return BUNDLE_EXECUTABLE.exec(process.execPath)?.[1] ?? null;
}

async function applicationsCopy(): Promise<ApplicationsCopy | null> {
  const present = await access(INSTALL_LOCATION.APPLICATIONS_BUNDLE).then(
    () => true,
    () => false,
  );
  if (!present) return null;
  const [bundleId, version, processes] = await Promise.all([
    plistValue(INSTALL_LOCATION.APPLICATIONS_BUNDLE, 'CFBundleIdentifier'),
    plistValue(
      INSTALL_LOCATION.APPLICATIONS_BUNDLE,
      'CFBundleShortVersionString',
    ),
    runningCommands(),
  ]);
  if (processes === null)
    return { bundleId: null, version: null, running: false };
  return {
    bundleId,
    version,
    running: processes
      .split('\n')
      .some((line) => line.includes(INSTALL_LOCATION.APPLICATIONS_EXECUTABLE)),
  };
}

async function ownIdentity() {
  const bundle = bundlePath();
  const bundleId =
    bundle === null ? null : await plistValue(bundle, 'CFBundleIdentifier');
  return { bundleId: bundleId ?? '', version: app.getVersion() };
}

function installLocationDeps(): InstallLocationDeps {
  return {
    bundlePath,
    applicationsCopy,
    ownIdentity,
    moveToApplications: (conflictHandler) =>
      app.moveToApplicationsFolder({ conflictHandler }),
    openApplications: async () =>
      (await shell.openPath(INSTALL_LOCATION.APPLICATIONS_BUNDLE)) === '',
  };
}

export function registerInstallLocation(
  window: BrowserWindow,
  signal: AbortSignal,
) {
  const deps = installLocationDeps();
  const trusted = (senderFrame: unknown) =>
    senderFrame === window.webContents.mainFrame;
  ipcMain.handle(INSTALL_LOCATION.PROMPT_CHANNEL, (event) => {
    if (!trusted(event.senderFrame))
      throw new Error('Unsupported install request.');
    return installLocationPrompt(deps);
  });
  ipcMain.handle(
    INSTALL_LOCATION.RUN_CHANNEL,
    async (event, ...args: unknown[]) => {
      const action = parseInstallRun(args[0]);
      if (!trusted(event.senderFrame) || action === null)
        throw new Error('Unsupported install request.');
      return runInstallLocation(deps, action);
    },
  );
  signal.addEventListener(
    'abort',
    () => {
      ipcMain.removeHandler(INSTALL_LOCATION.PROMPT_CHANNEL);
      ipcMain.removeHandler(INSTALL_LOCATION.RUN_CHANNEL);
    },
    { once: true },
  );
}
