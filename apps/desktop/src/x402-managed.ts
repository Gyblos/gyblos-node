// Owns one buyer utility until actual exit; never auto-restarts it or clears financial locks.
import {
  BUYER_RELAY_ONLY_ENV,
  ENVIRONMENT_SWITCH,
  NODE_ENVIRONMENT,
  RECEIPT_UPLOADER,
} from '@gyblos/config';
import {
  BUYER_TRANSPORT_ENV,
  buyerTransport,
  type SolanaNetwork,
} from '@gyblos/config/network';
import {
  BUYER_SIDECAR,
  isBuyerSessionConfigFailure,
} from '@gyblos/protocol/buyer-api';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import { isReceiptUploadAppVersion } from '@gyblos/protocol/receipt-upload';

import { BuyerHomeInUse, BuyerSessionRequired } from './buyer-error';
import { DESKTOP_X402 } from './x402/constants';

export function buyerEnvironment(
  home: string,
  relayToken: string | undefined,
  environment: Readonly<NodeJS.ProcessEnv>,
  // The packaged app's version: it turns on receipt uploads in the buyer, like a release CLI build.
  releaseVersion: string | undefined,
  network: SolanaNetwork,
) {
  if (
    relayToken !== undefined &&
    (!relayToken ||
      relayToken.length > DESKTOP_X402.MAX_RELAY_TOKEN ||
      /[\r\n]/.test(relayToken))
  )
    throw new Error('Invalid relay token');
  if (
    environment.GYBLOS_RELAYS &&
    (environment.GYBLOS_RELAYS.length > DESKTOP_X402.MAX_RELAYS_LENGTH ||
      /[\r\n]/.test(environment.GYBLOS_RELAYS))
  )
    throw new Error('Invalid relay configuration');
  const relayOnly = environment[BUYER_RELAY_ONLY_ENV];
  if (
    relayOnly !== undefined &&
    relayOnly !== ENVIRONMENT_SWITCH.off &&
    relayOnly !== ENVIRONMENT_SWITCH.on
  )
    throw new Error('Invalid relay mode');
  const addresses: NodeJS.ProcessEnv = {};
  for (const key of [
    NODE_ENVIRONMENT.irohBind,
    NODE_ENVIRONMENT.irohExternalAddress,
  ]) {
    const value = environment[key];
    if (value !== undefined) {
      if (
        value.length > DESKTOP_X402.MAX_TRANSPORT_ADDRESS ||
        /[\r\n]/.test(value)
      )
        throw new Error('Invalid transport address');
      addresses[key] = value;
    }
  }
  return {
    ...(environment.PATH ? { PATH: environment.PATH } : {}),
    ...(environment.HOME ? { HOME: environment.HOME } : {}),
    ...(environment.TMPDIR ? { TMPDIR: environment.TMPDIR } : {}),
    ...(environment.GYBLOS_RELAYS
      ? { GYBLOS_RELAYS: environment.GYBLOS_RELAYS }
      : {}),
    ...(relayOnly !== undefined ? { [BUYER_RELAY_ONLY_ENV]: relayOnly } : {}),
    ...(environment[BUYER_TRANSPORT_ENV] !== undefined
      ? { [BUYER_TRANSPORT_ENV]: buyerTransport(environment) }
      : {}),
    ...addresses,
    GYBLOS_HOME: home,
    [BUYER_SIDECAR.NETWORK_ENVIRONMENT]: network,
    ...uploadEnvironment(environment, releaseVersion),
    ...(relayToken !== undefined ? { GYBLOS_RELAY_TOKEN: relayToken } : {}),
  };
}

export interface BuyerWorker {
  on(event: 'spawn', callback: () => void): unknown;
  on(event: 'message', callback: (message: unknown) => void): unknown;
  on(event: 'exit', callback: (code: number) => void): unknown;
  postMessage(message: unknown): void;
  kill(): unknown;
}
interface Connection {
  url: string;
  token: string;
}
interface Running {
  exit: Promise<void>;
  post(message: unknown): boolean;
  stop(): void;
  stopWhenIdle(recover?: () => void): Promise<boolean>;
}
const agreedToStop = (message: unknown) =>
  typeof message === 'object' &&
  message !== null &&
  'kind' in message &&
  message.kind === BUYER_SIDECAR.IDLE;
function idleStop(worker: BuyerWorker, exit: Promise<void>, timeout: number) {
  let pending: ((ok: boolean) => void) | undefined;
  worker.on('message', (message) => {
    if (!message || typeof message !== 'object' || !('kind' in message)) return;
    if (
      message.kind === BUYER_SIDECAR.IDLE ||
      message.kind === BUYER_SIDECAR.BUSY
    ) {
      pending?.(message.kind === BUYER_SIDECAR.IDLE);
      pending = undefined;
    }
  });
  return async (recover?: () => void) => {
    if (pending) return false;
    let expired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answered = new Promise<boolean>((resolve, reject) => {
      pending = resolve;

      try {
        worker.postMessage(BUYER_SIDECAR.STOP_IF_IDLE);
      } catch (error) {
        pending = undefined;
        reject(error);
      }
    });
    try {
      const stopped = answered.then(async (idle) => {
        if (idle) {
          await exit;
          if (expired) recover?.();
        }
        return idle;
      });
      const deadline = new Promise<false>((resolve) => {
        timer = setTimeout(() => {
          expired = true;
          resolve(false);
        }, timeout);
      });
      return await Promise.race([stopped, deadline]);
    } finally {
      clearTimeout(timer);
    }
  };
}
function send(worker: BuyerWorker, message: unknown) {
  try {
    worker.postMessage(message);
    return true;
  } catch {
    return false;
  }
}
function refusal(kind: unknown) {
  if (isBuyerSessionConfigFailure(kind)) return new BuyerSessionRequired(kind);
  return kind === BUYER_SIDECAR.HOME_IN_USE ? new BuyerHomeInUse() : undefined;
}
function supervise(
  worker: BuyerWorker,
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
  let resolveReady = (_connection: Connection) => {};
  let rejectReady = (_reason: Error) => {};
  const ready = new Promise<Connection>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const fail = (error = new Error('Local buyer could not start')) => {
    if (exited) return;
    rejectReady(error);
    worker.kill();
  };
  let timer = setTimeout(fail, startMs);
  const requestStop = () => {
    try {
      worker.postMessage(BUYER_SIDECAR.STOP);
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
    if (!message || typeof message !== 'object') return fail();
    const value = message as Record<string, unknown>;
    const refused = refusal(value.kind);
    if (refused) return fail(refused);
    if (
      value.kind !== BUYER_SIDECAR.READY ||
      typeof value.url !== 'string' ||
      typeof value.token !== 'string' ||
      value.url.length > DESKTOP_X402.MAX_ID ||
      value.token.length > DESKTOP_X402.MAX_TOKEN_LENGTH
    ) {
      fail();
      return;
    }
    accepted = true;
    clearTimeout(timer);
    resolveReady({ url: value.url, token: value.token });
  });
  worker.on('exit', () => {
    exited = true;
    clearTimeout(timer);
    rejectReady(new Error('Local buyer exited'));
    onExit();
    finish();
  });
  return {
    ready,
    exit,
    post: (message: unknown) =>
      !exited && !stopping && accepted && send(worker, message),
    stopWhenIdle: idleStop(worker, exit, stopMs),
    stop() {
      if (exited || stopping) return;
      stopping = true;
      clearTimeout(timer);
      rejectReady(new Error('Local buyer is stopping'));
      timer = setTimeout(fail, stopMs);
      if (spawned) requestStop();
    },
  };
}
export class ManagedBuyer {
  private running: Running | null = null;
  private leaving = false;
  private closed = false;
  private readonly listeners = new Set<(message: unknown) => void>();
  constructor(
    private readonly fork: (
      home: string,
      relayToken: string | undefined,
      maxAtomic?: string,
      autoPrices?: TokenPricesV2 | null,
    ) => BuyerWorker,
    private readonly onExit: () => void,
    private readonly startMs: number = DESKTOP_X402.START_MS,
    private readonly stopMs: number = DESKTOP_X402.STOP_MS,
  ) {}
  async start(
    home: string,
    relayToken?: string,
    maxAtomic?: string,
    autoPrices?: TokenPricesV2 | null,
  ) {
    if (this.leaving) await this.stop();
    if (this.closed || this.running)
      throw new Error('A buyer is already running');
    const worker = this.fork(home, relayToken, maxAtomic, autoPrices);
    worker.on('message', (message) => {
      if (this.running !== operation) return;
      if (agreedToStop(message)) {
        this.leaving = true;
        this.onExit();
        send(worker, BUYER_SIDECAR.STOP);
      }
      for (const listener of this.listeners) listener(message);
    });
    const operation = supervise(
      worker,
      () => {
        this.running = null;
        this.onExit();
      },
      this.startMs,
      this.stopMs,
    );
    this.running = operation;
    this.leaving = false;
    return operation.ready;
  }
  async stopWhenIdle(recover?: () => void) {
    return (await this.running?.stopWhenIdle(recover)) ?? false;
  }
  async retireWhenIdle(recover?: () => void) {
    if (this.closed) return true;
    this.closed = true;
    const idle = this.running ? await this.running.stopWhenIdle(recover) : true;
    if (!idle) this.closed = false;
    return idle;
  }
  post(message: unknown) {
    return this.running?.post(message) ?? false;
  }
  listen(callback: (message: unknown) => void) {
    if (!this.running) return null;
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }
  async close() {
    this.closed = true;
    await this.stop();
  }
  async stop() {
    const running = this.running;
    running?.stop();
    await running?.exit;
  }
}

// Only a well-formed release version and an explicit collector URL reach the buyer; nothing else.
function uploadEnvironment(
  environment: Readonly<NodeJS.ProcessEnv>,
  releaseVersion: string | undefined,
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  if (releaseVersion && isReceiptUploadAppVersion(releaseVersion))
    result[RECEIPT_UPLOADER.releaseEnvironment] = releaseVersion;
  const url = environment[RECEIPT_UPLOADER.urlEnvironment];
  if (
    url &&
    url.length <= DESKTOP_X402.MAX_COLLECTOR_URL_LENGTH &&
    !/[\r\n]/.test(url)
  )
    result[RECEIPT_UPLOADER.urlEnvironment] = url;
  if (
    environment[RECEIPT_UPLOADER.observationsEnvironment] ===
    RECEIPT_UPLOADER.observationsOff
  )
    result[RECEIPT_UPLOADER.observationsEnvironment] =
      RECEIPT_UPLOADER.observationsOff;
  return result;
}
