import { fork, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, openSync, writeSync } from 'node:fs';
import { readFile, unlink } from 'node:fs/promises';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { NODE_ENVIRONMENT } from '@gyblos/config';
import { HOME_ENVIRONMENT, homeLayout } from '@gyblos/config/home';
import { STOP_MESSAGE } from '@gyblos/runtime';
import {
  processLockHeld,
  tryAcquireProcessLock,
  writePrivateFile,
  type ProcessLock,
} from '@gyblos/runtime/private-file';

import { EXIT, SERVICE } from './constants';
import { readEnvironmentFile } from './service-environment';
import { pipeName, taskName } from './service-windows';

function connectPipe(pipe: string) {
  return new Promise<Socket>((done, fail) => {
    const socket = connect(pipe);
    let connected = false;
    socket.on('error', (error: NodeJS.ErrnoException) => {
      if (!connected) fail(error);
    });
    socket.on('connect', () => {
      connected = true;
      done(socket);
    });
  });
}

async function connectControlPipe(pipe: string) {
  const started = Date.now();
  for (;;) {
    try {
      return await connectPipe(pipe);
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== 'ENOENT' ||
        Date.now() - started >= SERVICE.pipeConnectRetryMs
      )
        throw error;
      await delay(SERVICE.pipeConnectRetryDelayMs);
    }
  }
}

// Asks the supervisor on this pipe to stop the seller and waits until it has; false when none runs.
export async function requestStop(
  pipe: string,
  timeoutMs = (SERVICE.stopTimeoutSeconds + SERVICE.restartSeconds) *
    SERVICE.secondMs,
) {
  const deadline = Date.now() + timeoutMs;
  let socket: Socket;
  try {
    socket = await connectControlPipe(pipe);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    socket.destroy();
    throw new Error('the seller did not stop in time');
  }
  return new Promise<boolean>((done, fail) => {
    const timer = setTimeout(() => {
      socket.destroy();
      fail(new Error('the seller did not stop in time'));
    }, remaining);
    socket.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      fail(error);
    });
    socket.write(`${SERVICE.stopRequest}\n`);
    // The supervisor closes the connection once the seller has stopped.
    socket.on('close', (failed) => {
      clearTimeout(timer);
      if (!failed) done(true);
    });
    socket.resume();
  });
}

const SECRET = /^[0-9a-f]{32}$/;
// Resending the stop reaches a daemon still starting, which listens only once it has started.
const STOP_RESEND_MS = 2000;

const serviceFiles = (home: string) =>
  homeLayout({ [HOME_ENVIRONMENT.product]: home }).files;

export async function servicePipe(home: string) {
  const file = serviceFiles(home).servicePipe;
  try {
    const secret = (await readFile(file, 'utf8')).trim();
    return SECRET.test(secret) ? pipeName(secret) : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

interface ControlPipe {
  path: string;
  secret?: string;
}

function newServicePipe() {
  const secret = randomBytes(SERVICE.pipeSecretBytes).toString('hex');
  return { secret, path: pipeName(secret) };
}

async function publishServicePipe(file: string, secret: string) {
  await writePrivateFile(file, `${secret}\n`, SERVICE.pipeSecretBytes * 2 + 1);
}

async function retireServicePipe(file: string) {
  try {
    await unlink(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function supervisorLockHeld(home: string) {
  return processLockHeld(serviceFiles(home).serviceLock).catch(() => false);
}

async function retireOwnedPipe(
  file: string | undefined,
  note: (text: string) => void,
) {
  if (!file) return;
  try {
    await retireServicePipe(file);
  } catch {
    note('could not retire the service pipe');
  }
}

export interface WindowsStopOptions {
  trustUnlockedPipe?: boolean;
}

export async function stopWindowsService(
  home: string,
  options: WindowsStopOptions = {},
) {
  if (!(await supervisorLockHeld(home)) && options.trustUnlockedPipe !== true)
    return false;
  const pipe = await servicePipe(home);
  return pipe ? requestStop(pipe) : false;
}

// Whether a supervisor answers on this home's pipe.
export async function windowsServiceRunning(home: string) {
  if (!(await supervisorLockHeld(home))) return false;
  const pipe = await servicePipe(home).catch(() => undefined);
  if (!pipe) return false;
  try {
    const socket = await connectControlPipe(pipe);
    socket.destroy();
    return true;
  } catch {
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
      socket.end();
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
    for (const socket of this.waiting) socket.end();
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

function stopServer(server: Server, supervisor: Supervisor) {
  const sockets = new Set<Socket>();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.setEncoding('utf8');
    let request = '';
    socket.on('data', (chunk: string) => {
      request += chunk;
      if (Buffer.byteLength(request) > SERVICE.controlRequestMaxBytes) {
        socket.destroy();
        return;
      }
      if (request.trim() === SERVICE.stopRequest) supervisor.stop(socket);
    });
    socket.on('error', () => undefined);
  });
  return async () => {
    const closed = new Promise<void>((done) => server.close(() => done()));
    for (const socket of sockets) socket.destroy();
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
  const retirePipe = () => retireOwnedPipe(pipeFile, note);
  try {
    lock = await tryAcquireProcessLock(layout.files.serviceLock);
    if (!lock) {
      note('already running for this home');
      return EXIT.ok;
    }
    const control: ControlPipe = pipe ? { path: pipe } : newServicePipe();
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
    if (control.secret) {
      try {
        await publishServicePipe(layout.files.servicePipe, control.secret);
      } catch (error) {
        await close();
        throw error;
      }
    }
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
        await lock.release();
      } catch {
        note('could not release the service lock');
      }
    }
    open = false;
    closeSync(log);
  }
}
