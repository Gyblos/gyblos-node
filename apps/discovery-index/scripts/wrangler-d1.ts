// Owns what the operator scripts share: the pinned Wrangler, the D1 database name, compile-only Drizzle
// rendering (Wrangler takes SQL text, not bind parameters) and the one `wrangler d1 execute` call.
import {
  execFileSync,
  type ExecFileSyncOptionsWithStringEncoding,
} from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, posix, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { SQLWrapper } from 'drizzle-orm';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import { drizzle } from 'drizzle-orm/sqlite-proxy';

import { SOLANA_NETWORKS, type SolanaNetwork } from '@gyblos/config/network';

import type { DiscoveryDatabase } from '../src/d1-client';
import * as schema from '../src/schema';

export interface D1ScriptIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  query: (sql: string, remote: boolean) => unknown[];
  execute: (sql: string, remote: boolean) => void;
  now: () => number;
}

const DATABASES = {
  [SOLANA_NETWORKS.DEVNET]: 'gyblos-discovery',
  [SOLANA_NETWORKS.MAINNET]: 'gyblos-discovery-mainnet',
} as const satisfies Record<SolanaNetwork, string>;
const ENV_OPTION = '--env';
const CLOUDFLARE_ENV = 'CLOUDFLARE_ENV';
const ENV_PREFIX = `${ENV_OPTION}=`;
const ENV_USAGE = `${ENV_OPTION} takes only ${SOLANA_NETWORKS.MAINNET}; leave it out for the devnet index.\n`;

export function wranglerNetwork(
  argv: readonly string[],
): { network: SolanaNetwork; args: string[] } | undefined {
  const args: string[] = [];
  let network: SolanaNetwork | undefined;
  const rest = argv.values();
  for (const arg of rest) {
    if (arg !== ENV_OPTION && !arg.startsWith(ENV_PREFIX)) {
      args.push(arg);
      continue;
    }
    const value =
      arg === ENV_OPTION ? rest.next().value : arg.slice(ENV_PREFIX.length);
    if (network || value !== SOLANA_NETWORKS.MAINNET) return undefined;
    network = SOLANA_NETWORKS.MAINNET;
  }
  return { network: network ?? SOLANA_NETWORKS.DEVNET, args };
}

export function runForNetwork(
  argv: readonly string[],
  stderr: (text: string) => void,
  run: (args: string[], network: SolanaNetwork) => number,
) {
  const target = wranglerNetwork(argv);
  if (target) return run(target.args, target.network);
  stderr(ENV_USAGE);
  return 1;
}

// Drizzle's dialect safely renders its bound values; this compilation-only client fails if a query is
// accidentally executed here.
export function compileSql(build: (database: DiscoveryDatabase) => SQLWrapper) {
  const database = drizzle(
    async () => {
      throw new TypeError('Admin queries must be compiled before execution.');
    },
    { schema },
  );
  return new SQLiteSyncDialect().sqlToQuery(
    build(database).getSQL().inlineParams(),
  ).sql;
}

function installedWrangler(): string {
  const manifest: unknown = JSON.parse(
    readFileSync(
      createRequire(import.meta.url).resolve('wrangler/package.json'),
      'utf8',
    ),
  );
  const version: unknown =
    typeof manifest === 'object' && manifest !== null
      ? Reflect.get(manifest, 'version')
      : undefined;
  if (typeof version !== 'string')
    throw new Error('The installed Wrangler package has no version.');
  return `wrangler@${version}`;
}

// npm's npx script beside this Node binary, run by that binary: the same on every platform, with no shell
// (SQL never meets a command interpreter) and no npx.cmd, which Node does not spawn without one. Node's
// installers and version managers place npm at node_modules/npm next to node.exe on Windows and at
// lib/node_modules/npm under the prefix elsewhere; macOS and Linux fall back to npx on PATH.
export function wranglerLaunch(
  platform: NodeJS.Platform,
  execPath: string,
  args: readonly string[],
  exists: (path: string) => boolean = existsSync,
) {
  const wrangler = installedWrangler();
  const paths = platform === 'win32' ? win32 : posix;
  const bin = paths.dirname(execPath);
  const npx =
    platform === 'win32'
      ? paths.join(bin, 'node_modules', 'npm', 'bin', 'npx-cli.js')
      : paths.join(
          bin,
          '..',
          'lib',
          'node_modules',
          'npm',
          'bin',
          'npx-cli.js',
        );
  if (exists(npx)) return { file: execPath, args: [npx, wrangler, ...args] };
  // macOS and Linux run a PATH npx directly (execFile, no shell); Windows has only npx.cmd, which Node does
  // not spawn without a shell, so it needs npm beside node.exe.
  if (platform !== 'win32') return { file: 'npx', args: [wrangler, ...args] };
  throw new Error(
    "npm's npx was not found next to this Node.js; install Node.js with npm.",
  );
}

// Runs a program and returns its stdout; tests replace it.
export type RunProgram = (
  file: string,
  args: readonly string[],
  options: ExecFileSyncOptionsWithStringEncoding,
) => string | null;

// Runs one SQL command through Wrangler. `target` is `--remote` or `--local`; with `json`, Wrangler's
// JSON output is returned, otherwise its stdout is discarded. A failed launch or run throws a static
// error: Node's own error repeats the whole command line, SQL values (such as an invite's contact)
// included. Wrangler's own messages still reach this terminal and may quote the statement.
export function wranglerD1(
  sql: string,
  {
    target,
    json,
    network = SOLANA_NETWORKS.DEVNET,
  }: { target: '--remote' | '--local'; json: boolean; network?: SolanaNetwork },
  run: RunProgram = (file, args, options) =>
    execFileSync(file, [...args], options),
): string {
  const launch = wranglerLaunch(process.platform, process.execPath, [
    'd1',
    'execute',
    DATABASES[network],
    target,
    ...(network === SOLANA_NETWORKS.DEVNET ? [] : [ENV_OPTION, network]),
    ...(json ? ['--json'] : []),
    '--command',
    sql,
  ]);
  try {
    return (
      run(launch.file, launch.args, {
        cwd: resolve(dirname(fileURLToPath(import.meta.url)), '..'),
        env: Object.fromEntries(
          Object.entries(process.env).filter(
            ([name]) => name !== CLOUDFLARE_ENV,
          ),
        ),
        stdio: ['ignore', json ? 'pipe' : 'ignore', 'inherit'],
        encoding: 'utf8',
      }) ?? ''
    );
  } catch {
    throw new Error('Wrangler could not run the D1 command.');
  }
}

export const cellTime = (value: unknown) =>
  typeof value === 'number' ? new Date(value).toISOString() : '-';
export const cellText = (value: unknown) =>
  typeof value === 'string' && value ? value : '-';

export function wranglerQuery(
  sql: string,
  remote: boolean,
  network: SolanaNetwork = SOLANA_NETWORKS.DEVNET,
): unknown[] {
  const output = wranglerD1(sql, {
    target: remote ? '--remote' : '--local',
    json: true,
    network,
  });
  const parsed: unknown = JSON.parse(output);
  const first: unknown = Array.isArray(parsed) ? parsed[0] : undefined;
  const results: unknown =
    first && typeof first === 'object'
      ? Reflect.get(first, 'results')
      : undefined;
  return Array.isArray(results) ? results : [];
}
