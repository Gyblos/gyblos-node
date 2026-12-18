import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';

import { app, ipcMain, shell, type BrowserWindow } from 'electron';

import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { INSTALL_LOCATION } from './constants';
import { desktopDiagnostics } from './desktop-diagnostics';
import {
  installPromptSession,
  parseInstallRun,
  runInstallLocation,
  runsApplicationsCopy,
  type ApplicationsCopy,
  type InstallLocationDeps,
  type InstallReport,
} from './install-location';

const execute = promisify(execFile);
const BUNDLE_EXECUTABLE = /^(.+\.app)\/Contents\/MacOS\/[^/]+$/;
const { DIAGNOSTICS } = INSTALL_LOCATION;

function installLocationReport(
  sink: DiagnosticSink | undefined,
): InstallReport {
  const report = desktopDiagnostics({
    component: DIAGNOSTICS.COMPONENT,
    operation: DIAGNOSTICS.OPERATION,
    phases: Object.values(DIAGNOSTICS.PHASE),
    codes: Object.values(DIAGNOSTICS.CODE),
    sink,
  });
  return (phase, code) => report(phase, code, DIAGNOSTIC_LEVELS.WARN);
}

async function commandOutput(
  file: string,
  args: string[],
  report: InstallReport,
): Promise<string | null> {
  try {
    const { stdout } = await execute(file, args, {
      encoding: 'utf8',
      timeout: INSTALL_LOCATION.COMMAND_TIMEOUT_MS,
    });
    return stdout;
  } catch {
    report(DIAGNOSTICS.PHASE.PROBE, DIAGNOSTICS.CODE.PROBE_FAILED);
    return null;
  }
}

async function plistValue(
  bundle: string,
  key: string,
  report: InstallReport,
): Promise<string | null> {
  const output = await commandOutput(
    INSTALL_LOCATION.PLUTIL,
    ['-extract', key, 'raw', '-o', '-', join(bundle, 'Contents', 'Info.plist')],
    report,
  );
  const value = output?.trim();
  return value ? value : null;
}

function runningCommands(report: InstallReport): Promise<string | null> {
  return commandOutput(INSTALL_LOCATION.PS, ['-axo', 'comm='], report);
}

function bundlePath(): string | null {
  if (!app.isPackaged || process.platform !== 'darwin') return null;
  return BUNDLE_EXECUTABLE.exec(process.execPath)?.[1] ?? null;
}

async function applicationsCopy(
  report: InstallReport,
): Promise<ApplicationsCopy | null> {
  const present = await access(INSTALL_LOCATION.APPLICATIONS_BUNDLE).then(
    () => true,
    () => false,
  );
  if (!present) return null;
  const [bundleId, version, processes] = await Promise.all([
    plistValue(
      INSTALL_LOCATION.APPLICATIONS_BUNDLE,
      'CFBundleIdentifier',
      report,
    ),
    plistValue(
      INSTALL_LOCATION.APPLICATIONS_BUNDLE,
      'CFBundleShortVersionString',
      report,
    ),
    runningCommands(report),
  ]);
  if (processes === null)
    return { bundleId: null, version: null, running: false };
  return {
    bundleId,
    version,
    running: runsApplicationsCopy(processes, basename(process.execPath)),
  };
}

async function ownIdentity(report: InstallReport) {
  const bundle = bundlePath();
  const bundleId =
    bundle === null
      ? null
      : await plistValue(bundle, 'CFBundleIdentifier', report);
  return { bundleId: bundleId ?? '', version: app.getVersion() };
}

function installLocationDeps(report: InstallReport): InstallLocationDeps {
  return {
    bundlePath,
    applicationsCopy: () => applicationsCopy(report),
    ownIdentity: () => ownIdentity(report),
    moveToApplications: (conflictHandler) =>
      app.moveToApplicationsFolder({ conflictHandler }),
    openApplications: async () =>
      (await shell.openPath(INSTALL_LOCATION.APPLICATIONS_BUNDLE)) === '',
    report,
  };
}

export function registerInstallLocation(
  window: BrowserWindow,
  signal: AbortSignal,
  sink: DiagnosticSink | undefined,
) {
  const deps = installLocationDeps(installLocationReport(sink));
  const session = installPromptSession(deps);
  const trusted = (senderFrame: unknown) =>
    senderFrame === window.webContents.mainFrame;
  ipcMain.handle(INSTALL_LOCATION.PROMPT_CHANNEL, (event) => {
    if (!trusted(event.senderFrame))
      throw new Error('Unsupported install request.');
    return session.prompt();
  });
  ipcMain.handle(INSTALL_LOCATION.DISMISS_CHANNEL, (event) => {
    if (!trusted(event.senderFrame))
      throw new Error('Unsupported install request.');
    session.dismiss();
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
      ipcMain.removeHandler(INSTALL_LOCATION.DISMISS_CHANNEL);
    },
    { once: true },
  );
}
