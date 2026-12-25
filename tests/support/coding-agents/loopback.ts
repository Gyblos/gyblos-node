import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { AgentGateway } from './gateway';

const LAUNCHER = fileURLToPath(new URL('./loopback-child.ts', import.meta.url));
const SANDBOX = '/usr/bin/sandbox-exec';
const PROFILE =
  '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))(deny network-outbound (literal "/private/var/run/mDNSResponder"))';
const NAMESPACE =
  'ip link set lo up && uid="$1" && gid="$2" && shift 2 && exec setpriv --reuid "$uid" --regid "$gid" --clear-groups --no-new-privs "$@"';
const OUTPUT_CHARACTERS = 4_194_304;

const WITH_OWN_SERVER = [
  '"$1" serve --hostname 127.0.0.1 --port "$0" >/dev/null 2>&1 &',
  'until curl -s -o /dev/null "http://127.0.0.1:$0"',
  'do kill -0 $! || exit 1; sleep 0.2; done',
  'exec "$@"',
].join('\n');
export const withOwnServer = (program: readonly string[], port: number) => [
  '/bin/sh',
  '-c',
  WITH_OWN_SERVER,
  String(port),
  ...program,
];
export async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  server.close();
  await once(server, 'close');
  return address.port;
}

export const LOOPBACK_PATH = `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`;

export function loopbackMissing(): string | false {
  if (process.platform === 'darwin') return false;
  if (process.platform !== 'linux')
    return `No loopback-only network for ${process.platform}`;
  return spawnSync('sudo', ['-n', 'true']).status === 0
    ? false
    : 'A loopback-only network on Linux needs sudo without a password';
}

export interface LoopbackOutcome {
  readonly code: number | null;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly ms: number;
}

function start(
  command: readonly string[],
  options: LoopbackOptions,
): { child: ChildProcess; stop: () => void } {
  const { cwd, env, gateway, profile = PROFILE } = options;
  if (process.platform === 'darwin') {
    const child = spawn(SANDBOX, ['-p', profile, ...command], {
      cwd,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return {
      child,
      stop: () => {
        if (child.pid === undefined) return;
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          return;
        }
      },
    };
  }
  const child = spawn(
    'sudo',
    [
      '-n',
      'env',
      '-i',
      ...Object.entries(env).map(([name, value]) => `${name}=${value}`),
      'unshare',
      '--net',
      '--pid',
      '--fork',
      '--kill-child',
      '--mount-proc',
      'sh',
      '-c',
      NAMESPACE,
      'sh',
      String(process.getuid?.()),
      String(process.getgid?.()),
      process.execPath,
      LAUNCHER,
      String(gateway.port),
      gateway.socketPath,
      ...command,
    ],
    { cwd, stdio: ['pipe', 'pipe', 'pipe'] },
  );
  child.stdin.on('error', () => undefined);
  return { child, stop: () => child.stdin.end() };
}

export interface LoopbackOptions {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly gateway: Pick<AgentGateway, 'port' | 'socketPath'>;
  readonly timeoutMs: number;
  readonly profile?: string;
  readonly signal?: AbortSignal;
}

export async function onlyLoopback(
  command: readonly string[],
  options: LoopbackOptions,
): Promise<LoopbackOutcome> {
  const began = performance.now();
  const { child, stop } = start(command, options);
  const printed = { stdout: '', stderr: '' };
  for (const stream of ['stdout', 'stderr'] as const)
    child[stream]?.on('data', (part: Buffer) => {
      if (printed[stream].length < OUTPUT_CHARACTERS)
        printed[stream] += part.toString('utf8');
    });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, options.timeoutMs);
  options.signal?.addEventListener('abort', stop);
  if (options.signal?.aborted) stop();
  try {
    const [code]: unknown[] = await once(child, 'exit');
    return {
      code: typeof code === 'number' ? code : null,
      timedOut,
      ...printed,
      ms: Math.round(performance.now() - began),
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', stop);
    stop();
    child.stdout?.destroy();
    child.stderr?.destroy();
  }
}
