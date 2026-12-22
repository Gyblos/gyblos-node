// Child-process helpers: spawn, stop with SIGKILL fallback, port-free and readiness polling, main checks,
// and shutdown signal handling.
import {
  spawn,
  type ChildProcess,
  type SpawnOptions,
} from 'node:child_process';
import { once } from 'node:events';
import { write } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { RETRIES, TIMEOUTS } from '@gyblos/config';

export const spawnChild = (
  command: string,
  args: string[],
  options: SpawnOptions,
) => spawn(command, args, options);

export const isMain = (moduleUrl: string, entryPath: string | undefined) =>
  !!entryPath && pathToFileURL(entryPath).href === moduleUrl;

// Windows also stops a console program with Ctrl+Break (SIGBREAK); SIGTERM never arrives there.
const STOP_SIGNALS: readonly NodeJS.Signals[] =
  process.platform === 'win32'
    ? ['SIGINT', 'SIGTERM', 'SIGBREAK']
    : ['SIGINT', 'SIGTERM'];

export function onShutdown(handler: () => void) {
  for (const signal of STOP_SIGNALS) process.once(signal, handler);
  return () => {
    for (const signal of STOP_SIGNALS) process.removeListener(signal, handler);
  };
}

let activeHolds = 0;
let heldSignal: NodeJS.Signals | undefined;

function hasOtherHandlers(signal: NodeJS.Signals) {
  return process.listeners(signal).some((listener) => listener !== whileHeld);
}

function endBySignal(signal: NodeJS.Signals) {
  process.removeListener(signal, whileHeld);
  process.kill(process.pid, signal === 'SIGBREAK' ? 'SIGTERM' : signal);
}

function whileHeld(signal: NodeJS.Signals) {
  if (hasOtherHandlers(signal)) return;
  if (activeHolds > 0) heldSignal ??= signal;
  else endBySignal(signal);
}

export function holdShutdown() {
  for (const signal of STOP_SIGNALS)
    if (!process.listeners(signal).includes(whileHeld))
      process.prependListener(signal, whileHeld);
  activeHolds++;
  return () => {
    activeHolds--;
    const signal = heldSignal;
    if (activeHolds > 0 || !signal) return;
    heldSignal = undefined;
    if (hasOtherHandlers(signal)) process.emit(signal, signal);
    else endBySignal(signal);
  };
}

// Descriptor writes report failures through a callback rather than emitting Writable errors.
// Reporting is best-effort and must not interrupt state cleanup.
function writeShutdownNotice(text: string) {
  write(process.stderr.fd, text, () => undefined);
}

export function shutdownSignal(
  notice: (text: string) => void = writeShutdownNotice,
) {
  let resolve: () => void = () => {};
  const signalled = new Promise<void>((done) => {
    resolve = done;
  });
  let received = 0;
  const handler = () => {
    received++;
    if (received === 1) resolve();
    else if (received === 2) {
      try {
        notice(
          'Stopping: finishing state writes and withdrawing; please wait (Ctrl-C again is ignored).\n',
        );
      } catch {
        // A custom notice or invalid descriptor must never abort the protected stop.
      }
    }
  };
  for (const signal of STOP_SIGNALS) process.on(signal, handler);
  return {
    signalled,
    dispose() {
      for (const signal of STOP_SIGNALS)
        process.removeListener(signal, handler);
    },
  };
}

export async function stopChild(
  child: ChildProcess,
  signal: NodeJS.Signals = 'SIGTERM',
  timeoutMs: number = TIMEOUTS.stop,
) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill(signal);
  await Promise.race([
    exited,
    new Promise((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
  if (child.exitCode === null && child.signalCode === null)
    child.kill('SIGKILL');
}

export async function assertPortFree(
  url: string,
  error: () => Error = () => new Error('Host requires an unused local port.'),
) {
  try {
    await fetch(url, {
      signal: AbortSignal.timeout(TIMEOUTS.readinessRequest),
    });
  } catch {
    return;
  }
  throw error();
}

export async function waitReady(
  child: ChildProcess,
  url: string,
  options: {
    signal?: AbortSignal;
    expectedRunId?: string;
    attempts?: number;
    requestTimeout?: number;
    onMismatch?: () => Error;
    startupError?: () => boolean;
    exitMessage?: string;
    timeoutMessage?: string;
    checkSignalCode?: boolean;
    retryResponseErrors?: boolean;
    parseBody?: boolean;
  } = {},
) {
  for (
    let attempt = 0;
    attempt < (options.attempts ?? RETRIES.startup);
    attempt++
  ) {
    options.signal?.throwIfAborted();
    if (
      child.exitCode !== null ||
      (options.checkSignalCode !== false && child.signalCode !== null) ||
      options.startupError?.()
    )
      throw new Error(options.exitMessage ?? 'Host exited during startup.');
    let mismatchError: Error | undefined;
    let responseWasOk = false;
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(
          options.requestTimeout ?? TIMEOUTS.readinessRequest,
        ),
      });
      if (response.ok) {
        responseWasOk = true;
        const body =
          options.parseBody === false
            ? {}
            : ((await response.json()) as { runId?: string });
        if (options.expectedRunId && body.runId !== options.expectedRunId)
          throw (mismatchError =
            options.onMismatch?.() ??
            new Error('Host is not owned by this process.'));
        return;
      }
    } catch (error) {
      if (
        error === mismatchError ||
        (options.retryResponseErrors === false && responseWasOk)
      )
        throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, TIMEOUTS.startupPoll));
  }
  throw new Error(options.timeoutMessage ?? 'Host startup timeout.');
}
