import { GATEWAY_TUNNEL_SIDECAR } from '@gyblos/protocol/buyer-api';

import { GATEWAY_STATES } from './gateway-managed';
import {
  REMOTE_ACCESS_STATE,
  type RemoteAccessStatus,
} from './remote-access-model';

export interface TunnelStartInput {
  publicUrl: string;
  token?: string;
}
export interface TunnelStore {
  read(): Promise<string | undefined>;
  write(publicUrl: string): Promise<void>;
}
interface ManagedTunnelProcess {
  start(home: string, input?: TunnelStartInput): Promise<unknown>;
  stop(): Promise<void>;
  close(): Promise<void>;
  status(): { state: string };
}
function failureCode(error: unknown) {
  return error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined;
}
export class ManagedTunnel {
  private state: RemoteAccessStatus['state'] = REMOTE_ACCESS_STATE.OFF;
  private url: string | null = null;
  private draining = false;
  private lastPublicUrl: string | undefined;
  private lastFailure: RemoteAccessStatus['state'] | undefined;
  constructor(
    private readonly process: ManagedTunnelProcess,
    private readonly store: TunnelStore,
    private readonly home: string,
  ) {}
  status(): RemoteAccessStatus {
    if (
      this.process.status().state === GATEWAY_STATES.FAILED &&
      this.state !== REMOTE_ACCESS_STATE.ERROR &&
      this.state !== REMOTE_ACCESS_STATE.BINARY_MISSING
    )
      this.state = REMOTE_ACCESS_STATE.ERROR;
    return {
      state: this.state,
      url: this.state === REMOTE_ACCESS_STATE.ONLINE ? this.url : null,
      inFlight: null,
      ready: this.state === REMOTE_ACCESS_STATE.ONLINE,
      draining: this.draining,
    };
  }
  async enable(input: Partial<TunnelStartInput> = {}) {
    if (
      this.state === REMOTE_ACCESS_STATE.STARTING ||
      this.state === REMOTE_ACCESS_STATE.ONLINE
    )
      return this.status();
    const publicUrl =
      input.publicUrl ?? this.lastPublicUrl ?? (await this.store.read());
    if (!publicUrl) {
      this.state = REMOTE_ACCESS_STATE.ERROR;
      return this.status();
    }
    this.state = REMOTE_ACCESS_STATE.STARTING;
    this.url = null;
    this.draining = false;
    try {
      if (input.publicUrl) await this.store.write(publicUrl);
      await this.process.start(this.home, {
        publicUrl,
        ...(input.token !== undefined ? { token: input.token } : {}),
      });
      this.lastPublicUrl = publicUrl;
      this.url = publicUrl;
      this.state = REMOTE_ACCESS_STATE.ONLINE;
      this.lastFailure = undefined;
    } catch (error) {
      this.url = null;
      const current =
        failureCode(error) === GATEWAY_TUNNEL_SIDECAR.ACQUISITION_ERROR
          ? REMOTE_ACCESS_STATE.BINARY_MISSING
          : REMOTE_ACCESS_STATE.ERROR;
      this.state =
        error instanceof Error &&
        error.message === 'A gateway is already running' &&
        this.lastFailure
          ? this.lastFailure
          : current;
      this.lastFailure = this.state;
    }
    return this.status();
  }
  async disable() {
    if (
      this.state === REMOTE_ACCESS_STATE.OFF ||
      this.state === REMOTE_ACCESS_STATE.ERROR ||
      this.state === REMOTE_ACCESS_STATE.BINARY_MISSING
    )
      return this.status();
    this.draining = true;
    await this.process.stop();
    this.draining = false;
    if (this.process.status().state === GATEWAY_STATES.FAILED) {
      this.state = REMOTE_ACCESS_STATE.ERROR;
    } else {
      this.state = REMOTE_ACCESS_STATE.OFF;
      this.url = null;
    }
    return this.status();
  }
  async close() {
    this.draining = true;
    await this.process.close();
    this.draining = false;
    this.state = REMOTE_ACCESS_STATE.OFF;
    this.url = null;
  }
}
