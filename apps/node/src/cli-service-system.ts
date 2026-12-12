import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';

import { NODE_ENVIRONMENT, RUN_MODES, runMode } from '@gyblos/config';
import { userSid } from '@gyblos/runtime/windows-acl';

import { EXIT } from './constants';
import { launchAgentLoaded, windowsTaskState } from './service-restart';
import { stopWindowsService } from './service-run';

export interface ServiceSystem {
  platform: NodeJS.Platform;
  uid: number | undefined;
  accountHome: string;
  nodePath: string;
  repository: string;
  launcher?: string;
  run: (
    argv: readonly string[],
    options?: { quiet?: boolean },
  ) => Promise<number>;
  windowsUser: () => Promise<string>;
  stopWindowsService: typeof stopWindowsService;
  windowsTaskState: typeof windowsTaskState;
  launchAgentLoaded: (target: string) => Promise<boolean>;
}

function runCommand(argv: readonly string[], options?: { quiet?: boolean }) {
  return new Promise<number>((done) => {
    const [command, ...args] = argv;
    const child = spawn(command!, args, {
      stdio: options?.quiet ? ['ignore', 'ignore', 'ignore'] : 'inherit',
    });
    child.on('error', () => done(EXIT.failure));
    child.on('close', (code) => done(code ?? EXIT.failure));
  });
}

export function defaultServiceSystem(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): ServiceSystem {
  const packaged = runMode(environment) === RUN_MODES.PACKAGED;
  return {
    platform: process.platform,
    uid: process.getuid?.(),
    accountHome: homedir(),
    nodePath: process.execPath,
    repository: resolve(import.meta.dirname, '../../..'),
    ...(packaged
      ? { launcher: environment[NODE_ENVIRONMENT.launcher] ?? '' }
      : {}),
    run: runCommand,
    windowsUser: () => userSid(),
    stopWindowsService,
    windowsTaskState,
    launchAgentLoaded,
  };
}

export function ephemeralLauncher(launcher: string) {
  const parts = launcher.split(sep);
  return (
    parts.includes('_npx') ||
    parts.includes('dlx') ||
    parts.some((part) => part.startsWith('bunx-')) ||
    launcher.startsWith(realpathSync(tmpdir()) + sep) ||
    launcher.startsWith(tmpdir() + sep)
  );
}
