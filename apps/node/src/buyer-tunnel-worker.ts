import {
  execFile,
  fork,
  type ChildProcess,
  type ForkOptions,
} from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

import { BUYER_COMMANDS } from '@gyblos/buyer/constants';
import { CONNECTOR_WORKER } from '@gyblos/buyer/gateway-tunnel-connector';
import {
  TUNNEL,
  TUNNEL_ASSETS,
  TUNNEL_CODES,
  type TunnelCode,
} from '@gyblos/buyer/gateway-tunnel-constants';
import { TIMEOUTS } from '@gyblos/config';
import { buyerTunnelLayout } from '@gyblos/config/home-gateway';
import { STOP_MESSAGE } from '@gyblos/runtime/process';

async function cleanGroup(pid: number, environment: NodeJS.ProcessEnv) {
  if (process.platform === 'win32') {
    const root = process.env.SystemRoot;
    if (!root) throw new Error(TUNNEL_CODES.STOP);
    const config = buyerTunnelLayout(environment);
    const executable = config.executable(TUNNEL_ASSETS['win32-x64'].digest);
    const script = [
      "$ErrorActionPreference = 'Stop'",
      "Get-CimInstance Win32_Process -Filter ('ParentProcessId=' + $env:GYBLOS_GUARDIAN_PID) | ForEach-Object {",
      'if ($_.ExecutablePath -eq $env:GYBLOS_CONNECTOR_PATH) {',
      '$p = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue',
      'if ($p) { try { $null = $p.Handle; if ($p.Path -eq $env:GYBLOS_CONNECTOR_PATH -and [Math]::Abs(($p.StartTime.ToUniversalTime() - $_.CreationDate.ToUniversalTime()).Ticks) -lt 10) { $p.Kill(); $p.WaitForExit() } } finally { $p.Dispose() } }',
      '}}',
    ].join('\n');
    await promisify(execFile)(
      join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        env: {
          SystemRoot: root,
          GYBLOS_CONNECTOR_PATH: executable,
          GYBLOS_GUARDIAN_PID: String(pid),
        },
        windowsHide: true,
        timeout: TIMEOUTS.stop,
      },
    );
    return;
  }
  const deadline = performance.now() + TIMEOUTS.stop;
  let force = false;
  for (;;) {
    try {
      process.kill(-pid, force ? 'SIGKILL' : 'SIGTERM');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ESRCH')
        return;
      throw error;
    }
    if (performance.now() >= deadline) throw new Error(TUNNEL_CODES.STOP);
    await delay(TUNNEL.pollMs);
    force = true;
  }
}

export function launchConnector(
  token: string,
  environment: NodeJS.ProcessEnv,
  readiness: (ready: boolean) => void,
  listenerDescriptor: number | undefined,
  startWorker: (
    program: string,
    args: string[],
    options: ForkOptions,
  ) => ChildProcess = fork,
) {
  if (process.platform !== 'win32' && listenerDescriptor === undefined)
    throw new Error(TUNNEL_CODES.READY);
  const child = startWorker(
    process.argv[1]!,
    ['buyer', BUYER_COMMANDS.TUNNEL, CONNECTOR_WORKER],
    {
      env: { ...environment, [TUNNEL.tokenEnvironment]: token },
      stdio:
        listenerDescriptor === undefined
          ? ['ignore', 'ignore', 'ignore', 'ipc']
          : ['ignore', 'ignore', 'ignore', 'ipc', listenerDescriptor],
      detached: true,
      windowsHide: true,
    },
  );
  let failure: TunnelCode = TUNNEL_CODES.EXIT;
  let cleanupFailed = false;
  const exited = once(child, 'exit').then(
    async ([code]) => {
      if (code !== 0 && child.pid) {
        await cleanGroup(child.pid, environment).catch(() => {
          cleanupFailed = true;
        });
      }
      return failure;
    },
    () => failure,
  );
  child.on('message', (message: unknown) => {
    if (message && typeof message === 'object' && 'code' in message) {
      failure =
        Object.values(TUNNEL_CODES).find((code) => code === message.code) ??
        TUNNEL_CODES.EXIT;
    }
    if (
      message &&
      typeof message === 'object' &&
      'cleanup' in message &&
      message.cleanup === TUNNEL_CODES.STOP
    )
      cleanupFailed = true;
    if (
      message &&
      typeof message === 'object' &&
      'ready' in message &&
      typeof message.ready === 'boolean'
    )
      readiness(message.ready);
  });
  return {
    exited,
    async stop() {
      if (child.connected) child.send(STOP_MESSAGE, () => {});
      await exited;
      if (cleanupFailed) throw new Error(TUNNEL_CODES.STOP);
    },
  };
}
