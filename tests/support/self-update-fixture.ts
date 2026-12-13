import { createHash } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { UpdateSystem } from '@gyblos/node-app/cli-self-update';
import { UPDATE } from '@gyblos/node-app/cli-update';

export const CURRENT = '0.1.0-beta.16';
export const LATEST = '0.1.0-beta.17';
export const KEY = '{"synthetic":"not a real key"}\n';
const INSTALLER = '#!/bin/sh\necho synthetic installer\n';

const sha256 = (text: string) =>
  createHash('sha256').update(text).digest('hex');

export interface Fake {
  system: UpdateSystem;
  runs: {
    command: string;
    args: string[];
    env: Record<string, string | undefined>;
  }[];
  fetched: string[];
}

export function fake(
  options: {
    platform?: NodeJS.Platform;
    latest?: string;
    checksum?: string;
    cosign?: string;
    service?: 'active' | 'not installed';
    serviceOutdated?: () => Promise<boolean>;
    onRun?: (command: string, args: string[]) => Promise<number>;
    npmVersion?: string;
    insecure?: boolean;
  } = {},
): Fake {
  const runs: Fake['runs'] = [];
  const fetched: string[] = [];
  const installer = options.platform === 'win32' ? 'install.ps1' : 'install.sh';
  return {
    runs,
    fetched,
    system: {
      platform: options.platform ?? 'linux',
      fetch: async (url: string) => {
        fetched.push(url);
        if (url === UPDATE.latestUrl)
          return new Response(
            JSON.stringify({ tag_name: `v${options.latest ?? LATEST}` }),
          );
        if (url === `${UPDATE.downloadUrl}/${installer}`) {
          const response = new Response(INSTALLER);
          if (options.insecure)
            Object.defineProperty(response, 'url', {
              value: `http://example.invalid/${installer}`,
            });
          return response;
        }
        if (url === `${UPDATE.downloadUrl}/${installer}.sha256`)
          return new Response(
            `${options.checksum ?? sha256(INSTALLER)}  ${installer}\n`,
          );
        if (url === `${UPDATE.downloadUrl}/${installer}.sigstore.json`)
          return new Response('{}\n');
        return new Response('missing', { status: 404 });
      },
      run: async (command, args, env) => {
        runs.push({ command, args, env });
        return options.onRun ? options.onRun(command, args) : 0;
      },
      output: async (command, args) => {
        if (command === 'cosign' && args[0] === 'version') {
          if (options.cosign === undefined) return undefined;
          return `GitVersion:    v${options.cosign}\n`;
        }
        if (command === 'npm' && args[0] === 'ls')
          return JSON.stringify({
            dependencies: { gyblos: { version: options.npmVersion ?? LATEST } },
          });
        return '';
      },
      serviceState: async () => options.service ?? 'not installed',
      serviceOutdated: options.serviceOutdated ?? (async () => false),
    },
  };
}

export async function withHome(
  use: (home: string, output: ReturnType<typeof capture>) => Promise<void>,
  options: { mainnet?: boolean; packaged?: boolean; windows?: boolean } = {},
) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'gyblos-update-'));
  const home = join(root, 'home');
  const program = options.windows ? windowsProgram(home) : home;
  await mkdir(join(home, 'seller'), { recursive: true });
  await mkdir(join(program, 'app', `gyblos-${CURRENT}-linux-x64`), {
    recursive: true,
  });
  if (options.packaged !== false)
    await symlink(
      join(program, 'app', `gyblos-${CURRENT}-linux-x64`),
      join(program, 'app', 'current'),
    );
  await writeFile(join(home, 'seller', 'owner.json'), KEY);
  if (options.mainnet)
    await writeFile(
      join(home, 'config.toml'),
      'version = 1\n\n[node]\nnetwork = "mainnet"\n',
    );
  try {
    await use(home, capture());
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export const localAppData = (home: string) => join(dirname(home), 'local');

export const windowsProgram = (home: string) =>
  join(localAppData(home), 'Gyblos');

export function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    stdout: (text: string) => void out.push(text),
    stderr: (text: string) => void err.push(text),
  };
}

export const released = (home: string, extra: Record<string, string> = {}) => ({
  GYBLOS_HOME: home,
  GYBLOS_VERSION: CURRENT,
  GYBLOS_PACKAGED: '1',
  ...extra,
});

export const switchCurrent = (home: string) => async (command: string) => {
  if (command === 'cosign') return 0;
  await mkdir(join(home, 'app', `gyblos-${LATEST}-linux-x64`));
  await rm(join(home, 'app', 'current'));
  await symlink(
    join(home, 'app', `gyblos-${LATEST}-linux-x64`),
    join(home, 'app', 'current'),
  );
  return 0;
};
