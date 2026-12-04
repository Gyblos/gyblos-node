// The seller's background service on Windows: a scheduled task of the installing account, started at its
// logon, that runs `gyblos service-run` (service-run.ts) with no console window. Pure text, like
// service.ts: the task's XML, where it is kept and the schtasks commands that register and remove it.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { win32 } from 'node:path';

import type { ServiceSystem } from './cli-service';
import { SELLER_SERVICE, SERVICE, SERVICE_ERRORS } from './constants';
import {
  checkServiceRole,
  ServiceError,
  type ServiceInput,
  type ServicePlan,
  type ServiceRole,
} from './service';

// A drive path without the characters the task's XML, Task Scheduler (`%` expands variables) or cmd's
// quoting would misread.
export function checkWindowsPath(path: string) {
  if (!/^[A-Za-z]:\\/.test(path) || /[\0-\x1f\x7f"%<>&|^]/.test(path))
    throw new ServiceError(SERVICE_ERRORS.UNSAFE_PATH);
  return path;
}

// The supervisor's pipe, named by a random secret kept in the private seller home (service-run.ts):
// pipe names are machine-wide, and another account that could compute the name could take it first.
export const pipeName = (secret: string, role: ServiceRole = SELLER_SERVICE) =>
  `${role.pipePrefix}${secret}`;

// One task per account, so two accounts on one machine never replace or remove each other's.
export const taskName = (
  accountHome: string,
  role: ServiceRole = SELLER_SERVICE,
) =>
  `${role.taskName}-${createHash('sha256').update(accountHome.toLowerCase()).digest('hex').slice(0, SERVICE.taskHashCharacters)}`;

export async function stopGatewayTask(
  system: ServiceSystem,
  home: string,
  role: ServiceRole,
) {
  try {
    if (await system.stopWindowsService(home, role)) return;
    if (!(await system.windowsTaskRunning(taskName(system.accountHome, role))))
      return;
  } catch {
    throw new ServiceError(SERVICE_ERRORS.COMMAND_FAILED);
  }
  throw new ServiceError(SERVICE_ERRORS.COMMAND_FAILED);
}

const taskFile = (accountHome: string, file: string) =>
  win32.join(
    checkWindowsPath(accountHome),
    ...SERVICE.taskDirectory.split('/'),
    file,
  );

export function taskLocation(
  accountHome: string,
  role: ServiceRole = SELLER_SERVICE,
) {
  checkServiceRole(role);
  return {
    path: taskFile(accountHome, role.taskFile),
    files: [taskFile(accountHome, role.taskScript)],
    disable: [
      ['schtasks.exe', '/Delete', '/TN', taskName(accountHome, role), '/F'],
    ],
    reload: [],
    // After the supervisor stops the seller gracefully over its pipe (cli-service.ts).
    restart: [['schtasks.exe', '/Run', '/TN', taskName(accountHome, role)]],
  };
}

const xml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

// The script the task runs: the launcher's supervisor for this home. A file, because conhost splits and
// rejoins its command line, which keeps a lone quoted path but not quotes nested inside another.
function taskScript(input: ServiceInput, role: ServiceRole) {
  return [
    '@echo off',
    `rem ${role.description} service, started by the scheduled task ${taskName(input.accountHome, role)}.`,
    `"${input.launcher}" ${role.supervisorCommand.join(' ')} --home "${input.home}" --config "${input.config}"`,
    '',
  ].join('\r\n');
}

// The seller home the installed task runs: the --home its script passes the supervisor. Restart and
// uninstall stop the supervisor through that home's pipe, whatever GYBLOS_HOME the invoking shell has.
export function taskScriptHome(script: string): string | undefined {
  const home = / --home "([^"]+)"/.exec(script)?.[1];
  if (home === undefined) return undefined;
  try {
    return checkWindowsPath(home);
  } catch {
    return undefined;
  }
}
export async function installedTaskHome(
  accountHome: string,
  role: ServiceRole = SELLER_SERVICE,
) {
  try {
    return taskScriptHome(
      await readFile(taskFile(accountHome, role.taskScript), 'utf8'),
    );
  } catch {
    return undefined;
  }
}

// conhost --headless gives the seller a console without a window.
function action(input: ServiceInput, role: ServiceRole) {
  return {
    command: '%SystemRoot%\\System32\\conhost.exe',
    arguments: `--headless cmd.exe /d /c "${taskFile(input.accountHome, role.taskScript)}"`,
  };
}

function taskXml(input: ServiceInput, role: ServiceRole) {
  const run = action(input, role);
  const user = xml(input.windowsUser ?? '');
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    `  <RegistrationInfo><Description>${role.description}</Description></RegistrationInfo>`,
    `  <Triggers><LogonTrigger><Enabled>true</Enabled><UserId>${user}</UserId></LogonTrigger></Triggers>`,
    '  <Principals>',
    `    <Principal id="Author"><UserId>${user}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal>`,
    '  </Principals>',
    '  <Settings>',
    '    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
    '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
    '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
    '    <StartWhenAvailable>true</StartWhenAvailable>',
    '    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>',
    '    <AllowStartOnDemand>true</AllowStartOnDemand>',
    '    <Enabled>true</Enabled>',
    '    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>',
    '  </Settings>',
    '  <Actions Context="Author">',
    '    <Exec>',
    `      <Command>${xml(run.command)}</Command>`,
    `      <Arguments>${xml(run.arguments)}</Arguments>`,
    `      <WorkingDirectory>${xml(input.home)}</WorkingDirectory>`,
    '    </Exec>',
    '  </Actions>',
    '</Task>',
    '',
  ].join('\r\n');
}

export function taskPlan(
  input: ServiceInput,
  role: ServiceRole = SELLER_SERVICE,
): ServicePlan {
  if (input.launcher === undefined || !input.windowsUser)
    throw new ServiceError(SERVICE_ERRORS.PLATFORM_UNSUPPORTED);
  if (!/^S-1-[0-9-]+$/.test(input.windowsUser))
    throw new ServiceError(SERVICE_ERRORS.UNSAFE_PATH);
  for (const path of [
    input.launcher,
    input.home,
    input.config,
    input.environmentFile,
    input.logFile,
  ])
    checkWindowsPath(path);
  const location = taskLocation(input.accountHome, role);
  return {
    ...location,
    contents: taskXml(input, role),
    encoding: 'utf16le',
    extra: [
      {
        path: taskFile(input.accountHome, role.taskScript),
        contents: taskScript(input, role),
      },
    ],
    enable: [
      [
        'schtasks.exe',
        '/Create',
        '/TN',
        taskName(input.accountHome, role),
        '/XML',
        location.path,
      ],
      ['schtasks.exe', '/Run', '/TN', taskName(input.accountHome, role)],
    ],
    notes: [
      `It starts when you log in and runs in the background without a window; its log is ${input.logFile}. Windows has no per-service memory or CPU limit; the startup headroom check still applies.`,
    ],
  };
}
