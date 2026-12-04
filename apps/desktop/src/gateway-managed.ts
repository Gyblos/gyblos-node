import { GATEWAY_SIDECAR } from '@gyblos/protocol/buyer-api';

export const GATEWAY_MANAGED = {
  START_MS: 60_000,
  STOP_MS: 15_000,
  MAX_PORT: 65_535,
} as const;

export interface GatewayWorker {
  on(event: 'spawn', callback: () => void): unknown;
  on(event: 'message', callback: (message: unknown) => void): unknown;
  on(event: 'exit', callback: (code: number) => void): unknown;
  postMessage(message: unknown): void;
  kill(): unknown;
}
export interface GatewayConnection {
  url: string;
  port: number;
}
export type GatewayState = 'stopped' | 'starting' | 'running' | 'failed';
interface Running {
  exit: Promise<void>;
  stop(): void;
}
function readyConnection(message: unknown): GatewayConnection | null {
  if (!message || typeof message !== 'object') return null;
  const value = message as Record<string, unknown>;
  if (
    value.kind !== GATEWAY_SIDECAR.READY ||
    typeof value.url !== 'string' ||
    !value.url ||
    value.url.length > GATEWAY_SIDECAR.MAX_URL ||
    /[\r\n]/.test(value.url) ||
    typeof value.port !== 'number' ||
    !Number.isSafeInteger(value.port) ||
    value.port < 1 ||
    value.port > GATEWAY_MANAGED.MAX_PORT
  )
    return null;
  return { url: value.url, port: value.port };
}
function errorCode(message: unknown): string | null {
  if (!message || typeof message !== 'object') return null;
  const value = message as Record<string, unknown>;
  if (
    value.kind !== GATEWAY_SIDECAR.ERROR ||
    typeof value.code !== 'string' ||
    !value.code ||
    value.code.length > GATEWAY_SIDECAR.MAX_MESSAGE ||
    /[\r\n]/.test(value.code)
  )
    return null;
  return value.code;
}
function supervise(
  worker: GatewayWorker,
  onExit: () => void,
  startMs: number,
  stopMs: number,
) {
  let spawned = false;
  let stopping = false;
  let exited = false;
  let accepted = false;
  let finish!: () => void;
  const exit = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let resolveReady = (_connection: GatewayConnection) => {};
  let rejectReady = (_reason: Error) => {};
  const ready = new Promise<GatewayConnection>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const fail = (error = new Error('Local gateway could not start')) => {
    if (exited) return;
    rejectReady(error);
    worker.kill();
  };
  let timer = setTimeout(fail, startMs);
  const requestStop = () => {
    try {
      worker.postMessage(GATEWAY_SIDECAR.STOP);
    } catch {
      fail();
    }
  };
  worker.on('spawn', () => {
    spawned = true;
    if (stopping) requestStop();
  });
  worker.on('message', (message) => {
    if (exited || stopping || accepted) return;
    const connection = readyConnection(message);
    if (connection) {
      accepted = true;
      clearTimeout(timer);
      resolveReady(connection);
      return;
    }
    const code = errorCode(message);
    fail(
      code
        ? new Error(`Local gateway could not start: ${code}`)
        : new Error('Local gateway could not start'),
    );
  });
  worker.on('exit', () => {
    exited = true;
    clearTimeout(timer);
    rejectReady(new Error('Local gateway exited'));
    onExit();
    finish();
  });
  return {
    ready,
    exit,
    stop() {
      if (exited || stopping) return;
      stopping = true;
      clearTimeout(timer);
      rejectReady(new Error('Local gateway is stopping'));
      timer = setTimeout(fail, stopMs);
      if (spawned) requestStop();
    },
  };
}
export class ManagedGateway {
  private running: Running | null = null;
  private closed = false;
  private state: GatewayState = 'stopped';
  constructor(
    private readonly fork: (home: string) => GatewayWorker,
    private readonly onExit: () => void,
    private readonly startMs: number = GATEWAY_MANAGED.START_MS,
    private readonly stopMs: number = GATEWAY_MANAGED.STOP_MS,
  ) {}
  status(): { state: GatewayState } {
    return { state: this.state };
  }
  async start(home: string) {
    if (this.closed || this.running)
      throw new Error('A gateway is already running');
    this.state = 'starting';
    const operation = supervise(
      this.fork(home),
      () => {
        if (this.state !== 'failed') this.state = 'stopped';
        this.running = null;
        this.onExit();
      },
      this.startMs,
      this.stopMs,
    );
    this.running = operation;
    try {
      const connection = await operation.ready;
      this.state = 'running';
      return connection;
    } catch (error) {
      this.state = 'failed';
      throw error;
    }
  }
  async close() {
    this.closed = true;
    await this.stop();
  }
  async stop() {
    const running = this.running;
    running?.stop();
    await running?.exit;
    if (!this.running) this.state = 'stopped';
  }
}
