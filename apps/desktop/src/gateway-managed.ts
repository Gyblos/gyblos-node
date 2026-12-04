import { LOCALHOST } from '@gyblos/config';
import { GATEWAY_SIDECAR } from '@gyblos/protocol/buyer-api';

export const GATEWAY_MANAGED = {
  START_MS: 60_000,
  STOP_MS: 2_100_000,
} as const;
export const GATEWAY_STATES = {
  STOPPED: 'stopped',
  STARTING: 'starting',
  RUNNING: 'running',
  FAILED: 'failed',
} as const;
export type GatewayState = (typeof GATEWAY_STATES)[keyof typeof GATEWAY_STATES];

export interface GatewayWorker {
  on(event: 'spawn', callback: () => void): unknown;
  on(event: 'message', callback: (message: unknown) => void): unknown;
  on(event: 'exit', callback: (code: number) => void): unknown;
  on(event: 'error', callback: () => void): unknown;
  postMessage(message: unknown): void;
  kill(): unknown;
}
export interface GatewayConnection {
  url: string;
  port: number;
}
export class GatewayManagedError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'GatewayManagedError';
  }
}
interface Running {
  exit: Promise<void>;
  stop(): void;
}
const ERROR_CODE = /^(?:GATEWAY|TUNNEL)_[A-Z0-9_]{1,48}$/;
function handshake(message: unknown) {
  if (!message || typeof message !== 'object')
    return { kind: 'invalid' as const };
  const value = message as Record<string, unknown>;
  if (
    value.kind === GATEWAY_SIDECAR.ERROR &&
    typeof value.code === 'string' &&
    ERROR_CODE.test(value.code)
  )
    return { kind: 'error' as const, code: value.code };
  if (
    value.kind !== GATEWAY_SIDECAR.READY ||
    typeof value.port !== 'number' ||
    !Number.isSafeInteger(value.port) ||
    value.port < 1 ||
    value.port > GATEWAY_SIDECAR.MAX_PORT ||
    typeof value.url !== 'string' ||
    value.url !== `http://${LOCALHOST}:${value.port}`
  )
    return { kind: 'invalid' as const };
  return {
    kind: 'ready' as const,
    connection: { url: value.url, port: value.port },
  };
}
function handshakeFailure(
  outcome: { kind: 'error'; code: string } | { kind: 'invalid' },
) {
  return outcome.kind === 'error'
    ? new GatewayManagedError(
        `Local gateway could not start: ${outcome.code}`,
        outcome.code,
      )
    : new Error('Local gateway could not start');
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function requestGatewayStop(worker: GatewayWorker, fail: () => void) {
  try {
    worker.postMessage(GATEWAY_SIDECAR.STOP);
  } catch {
    fail();
  }
}
function supervise(
  worker: GatewayWorker,
  onExit: (code: number | null) => void,
  startMs: number,
  stopMs: number,
  acceptedMessage?: (message: unknown) => boolean,
) {
  let spawned = false;
  let stopping = false;
  let terminal = false;
  let exited = false;
  let accepted = false;
  const exiting = deferred<void>();
  const readiness = deferred<GatewayConnection>();
  const kill = () => {
    try {
      worker.kill();
    } catch {}
  };
  const fail = (error = new Error('Local gateway could not start')) => {
    if (exited || terminal) return;
    terminal = true;
    readiness.reject(error);
    kill();
  };
  let timer = setTimeout(fail, startMs);
  const requestStop = () => requestGatewayStop(worker, fail);
  worker.on('spawn', () => {
    spawned = true;
    if (terminal) return kill();
    if (stopping) requestStop();
  });
  worker.on('error', () => fail(new Error('Local gateway failed')));
  worker.on('message', (message) => {
    if (exited || stopping || terminal || accepted) {
      if (
        accepted &&
        !exited &&
        !terminal &&
        acceptedMessage?.(message) !== true
      )
        fail();
      return;
    }
    const outcome = handshake(message);
    if (outcome.kind === 'ready') {
      accepted = true;
      clearTimeout(timer);
      readiness.resolve(outcome.connection);
      return;
    }
    fail(handshakeFailure(outcome));
  });
  worker.on('exit', (exitCode) => {
    const code = typeof exitCode === 'number' ? exitCode : null;
    exited = true;
    clearTimeout(timer);
    readiness.reject(new Error('Local gateway exited'));
    onExit(code);
    exiting.resolve();
  });
  return {
    ready: readiness.promise,
    exit: exiting.promise,
    stop() {
      if (exited || stopping) return;
      stopping = true;
      clearTimeout(timer);
      readiness.reject(new Error('Local gateway is stopping'));
      timer = setTimeout(() => {
        terminal = true;
        kill();
      }, stopMs);
      if (spawned) requestStop();
    },
  };
}
export class ManagedGateway<StartInput = undefined> {
  private running: Running | null = null;
  private closed = false;
  private requested = false;
  private state: GatewayState = GATEWAY_STATES.STOPPED;
  constructor(
    private readonly fork: (home: string, input?: StartInput) => GatewayWorker,
    private readonly onExit: () => void,
    private readonly startMs: number = GATEWAY_MANAGED.START_MS,
    private readonly stopMs: number = GATEWAY_MANAGED.STOP_MS,
    private readonly acceptedMessage?: (message: unknown) => boolean,
  ) {}
  status(): { state: GatewayState } {
    return { state: this.state };
  }
  async start(home: string, input?: StartInput) {
    if (this.closed || this.running)
      throw new Error('A gateway is already running');
    this.state = GATEWAY_STATES.STARTING;
    let worker: GatewayWorker;
    try {
      worker = this.fork(home, input);
    } catch (error) {
      this.state = GATEWAY_STATES.FAILED;
      throw error;
    }
    const operation = supervise(
      worker,
      (code) => {
        this.running = null;
        this.state =
          this.requested && code === 0
            ? GATEWAY_STATES.STOPPED
            : GATEWAY_STATES.FAILED;
        this.requested = false;
        this.onExit();
      },
      this.startMs,
      this.stopMs,
      this.acceptedMessage,
    );
    this.running = operation;
    try {
      const connection = await operation.ready;
      if (this.running !== operation) throw new Error('Local gateway exited');
      this.state = GATEWAY_STATES.RUNNING;
      return connection;
    } catch (error) {
      if (this.state === GATEWAY_STATES.STARTING)
        this.state = GATEWAY_STATES.FAILED;
      throw error;
    }
  }
  async close() {
    this.closed = true;
    await this.stop();
  }
  async stop() {
    const running = this.running;
    if (running) this.requested = true;
    running?.stop();
    await running?.exit;
    if (!this.running && this.state !== GATEWAY_STATES.FAILED)
      this.state = GATEWAY_STATES.STOPPED;
  }
}
