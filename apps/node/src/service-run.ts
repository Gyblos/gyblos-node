import { fork, type ChildProcess } from 'node:child_process';
import { closeSync, openSync, writeSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { NODE_ENVIRONMENT } from '@gyblos/config';
import { HOME_ENVIRONMENT, homeLayout } from '@gyblos/config/home';
import { STOP_MESSAGE } from '@gyblos/runtime';
import {
  tryAcquireProcessLock,
  type ProcessLock,
} from '@gyblos/runtime/private-file';

import { EXIT, SERVICE } from './constants';
import { readEnvironmentFile } from './service-environment';
import {
  newServicePipe,
  publishServicePipe,
  retireServicePipe,
  type ControlPipe,
} from './service-pipe';
import { taskName } from './service-windows';

// Resending the stop reaches a daemon still starting, which listens only once it has started.
const STOP_RESEND_MS = 2000;

export {
  requestStop,
  servicePipe,
  stopWindowsService,
  windowsServiceRunning,
} from './service-pipe';
export type { WindowsStopOptions } from './service-pipe';

async function retireOwnedPipe(
  file: string | undefined,
  note: (text: string) => void,
) {
  if (!file) return true;
  try {
    await retireServicePipe(file);
    return true;
  } catch {
    note('could not retire the service pipe');
    return false;
  }
}

// Resolves the child's exit code; a failed IPC send never turns into a rejection.
function exited(child: ChildProcess) {
  return new Promise<number | null>((done) => {
    child.on('error', () => undefined);
    child.once('exit', (code) => done(code));
  });
}

class Supervisor {
  private child: ChildProcess | undefined;
  private stopping = false;
  private finished = false;
  private readonly waiting: Socket[] = [];
  private readonly wake = new AbortController();

  constructor(
    private readonly log: (text: string) => void,
    private readonly start: () => ChildProcess,
  ) {}

  stop(socket: Socket) {
    // Once the supervisor has finished, nothing runs: answer at once.
    if (this.finished) {
      socket.end(`${SERVICE.stopResponse}\n`);
      return;
    }
    this.waiting.push(socket);
    if (this.stopping) return;
    this.stopping = true;
    this.log('stop requested');
    this.wake.abort();
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    const send = () => child.send(STOP_MESSAGE, () => undefined);
    send();
    const resend = setInterval(send, STOP_RESEND_MS);
    const kill = setTimeout(
      () => child.kill(),
      SERVICE.stopTimeoutSeconds * SERVICE.secondMs,
    );
    child.once('exit', () => {
      clearInterval(resend);
      clearTimeout(kill);
    });
  }

  // Runs the seller until it exits cleanly, is stopped, or fails too often; resolves the exit code.
  async run() {
    const failures: number[] = [];
    while (!this.stopping) {
      this.child = this.start();
      const code = await exited(this.child);
      this.child = undefined;
      if (this.stopping) break;
      if (code === EXIT.ok) return EXIT.ok;
      const now = Date.now();
      failures.push(now);
      while (
        failures[0]! <
        now - SERVICE.startLimitIntervalSeconds * SERVICE.secondMs
      )
        failures.shift();
      if (failures.length >= SERVICE.startLimitBurst) {
        this.log(
          `the seller failed ${failures.length} times; not restarting it until the next logon or \`schtasks /Run /TN ${taskName(homedir())}\``,
        );
        return EXIT.failure;
      }
      this.log(
        `the seller exited with ${code}; restarting in ${SERVICE.restartSeconds}s`,
      );
      await delay(SERVICE.restartSeconds * SERVICE.secondMs, undefined, {
        signal: this.wake.signal,
      }).catch(() => undefined);
    }
    return EXIT.ok;
  }

  finish() {
    this.finished = true;
    for (const socket of this.waiting) socket.end(`${SERVICE.stopResponse}\n`);
  }
}

function listen(server: Server, path: string) {
  return new Promise<boolean>((done, fail) => {
    server.once('error', (error: NodeJS.ErrnoException) =>
      error.code === 'EADDRINUSE' ? done(false) : fail(error),
    );
    server.listen(path, () => done(true));
  });
}

function forkSeller(input: {
  program: string;
  home: string;
  config: string;
  environment: Record<string, string> | undefined;
  log: number;
}) {
  return fork(input.program, [...SERVICE.start], {
    cwd: input.home,
    env: {
      ...process.env,
      ...input.environment,
      [HOME_ENVIRONMENT.product]: input.home,
      [NODE_ENVIRONMENT.config]: input.config,
    },
    // The packaged bundle needs no loader; the service never runs from a checkout.
    execArgv: [],
    stdio: ['ignore', input.log, input.log, 'ipc'],
    windowsHide: true,
  });
}

export interface ServiceRunOptions {
  // The entry the child runs with `start`, and the pipe stop requests arrive on; tests replace both.
  program?: string;
  pipe?: string;
}

function serviceLockOptions(secret: string | undefined) {
  return secret === undefined ? {} : { tag: secret };
}

async function publishControlPipe(
  control: ControlPipe,
  file: string,
  close: () => Promise<void>,
) {
  if (!control.secret) return;
  try {
    await publishServicePipe(file, control.secret);
  } catch (error) {
    await close();
    throw error;
  }
}

function stopServer(server: Server, supervisor: Supervisor) {
  const sockets = new Set<Socket>();
  const pending = new Set<Socket>();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => {
      sockets.delete(socket);
      pending.delete(socket);
    });
    if (pending.size >= SERVICE.controlPendingConnections) {
      socket.destroy();
      return;
    }
    pending.add(socket);
    socket.setTimeout(SERVICE.controlIdleMs);
    socket.on('timeout', () => socket.destroy());
    socket.setEncoding('utf8');
    let request = '';
    socket.on('data', (chunk: string) => {
      request += chunk;
      if (Buffer.byteLength(request) > SERVICE.controlRequestMaxBytes) {
        socket.destroy();
        return;
      }
      if (request.trim() === SERVICE.stopRequest) {
        pending.delete(socket);
        socket.setTimeout(0);
        supervisor.stop(socket);
      }
    });
    socket.on('error', () => undefined);
  });
  return async () => {
    const closed = new Promise<void>((done) => server.close(() => done()));
    for (const socket of sockets) if (!socket.writableEnded) socket.destroy();
    await closed;
  };
}

export async function serviceRun(
  args: readonly string[],
  { program = process.argv[1]!, pipe }: ServiceRunOptions = {},
) {
  const { values } = parseArgs({
    args: [...args],
    options: { home: { type: 'string' }, config: { type: 'string' } },
  });
  if (!values.home || !values.config)
    throw new Error('service-run needs --home and --config');
  const layout = homeLayout({ [HOME_ENVIRONMENT.product]: values.home });
  const log = openSync(layout.files.serviceLog, 'a', SERVICE.logMode);
  let open = true;
  const note = (text: string) => {
    if (open)
      writeSync(log, `${new Date().toISOString()} gyblos service: ${text}\n`);
  };
  let lock: ProcessLock | undefined;
  let pipeFile: string | undefined;
  let pipeRetired = false;
  const retirePipe = async () => {
    pipeRetired = await retireOwnedPipe(pipeFile, note);
  };
  const control: ControlPipe = pipe ? { path: pipe } : newServicePipe();
  try {
    lock = await tryAcquireProcessLock(
      layout.files.serviceLock,
      serviceLockOptions(control.secret),
    );
    if (!lock) {
      note('already running for this home');
      return EXIT.ok;
    }
    if (control.secret) {
      pipeFile = layout.files.servicePipe;
      await retireServicePipe(pipeFile);
    }
    const environment = await readEnvironmentFile(
      layout.files.sellerEnvironment,
    );
    const supervisor = new Supervisor(note, () =>
      forkSeller({
        program,
        home: values.home!,
        config: values.config!,
        environment,
        log,
      }),
    );
    const server = createServer();
    const close = stopServer(server, supervisor);
    if (!(await listen(server, control.path))) {
      note('could not claim the service pipe');
      return EXIT.failure;
    }
    await publishControlPipe(control, layout.files.servicePipe, close);
    note('started');
    const code = await supervisor.run();
    note('stopped');
    await retirePipe();
    supervisor.finish();
    await close();
    return code;
  } catch (error) {
    note(`could not run the seller: ${(error as Error).message}`);
    return EXIT.failure;
  } finally {
    await retirePipe();
    if (lock) {
      try {
        await lock.release({ preserve: !pipeRetired });
      } catch {
        note('could not release the service lock');
      }
    }
    open = false;
    closeSync(log);
  }
}
