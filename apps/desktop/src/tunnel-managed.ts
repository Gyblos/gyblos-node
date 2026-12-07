import { PORTAL_TUNNEL_SIDECAR } from '@gyblos/protocol/buyer-api';

import { PORTAL_STATES } from './portal-managed';
import {
  REMOTE_ACCESS_STATE,
  type RemoteAccessStatus,
} from './remote-access-model';

export interface TunnelStartInput {
  publicUrl: string;
  token?: string;
}
export interface TunnelSetup {
  publicUrl: string;
  token: string;
}
export interface TunnelStore {
  read(): Promise<TunnelSetup | undefined>;
  write(setup: TunnelSetup): Promise<void>;
}
interface ManagedTunnelProcess {
  start(home: string, input?: TunnelStartInput): Promise<unknown>;
  stop(): Promise<void>;
  close(): Promise<void>;
  status(): { state: string };
}
export function parseTunnelReadyState(message: unknown) {
  if (!message || typeof message !== 'object' || Array.isArray(message))
    return undefined;
  const value = Object.fromEntries(Object.entries(message));
  if (
    Object.keys(value).sort().join(',') !== 'kind,ready' ||
    value.kind !== PORTAL_TUNNEL_SIDECAR.READY_STATE ||
    typeof value.ready !== 'boolean'
  )
    return undefined;
  return value.ready;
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
  private connectorReady = false;
  private connectorObserved = false;
  private starting = false;
  private generation = 0;
  private configured = false;
  private startingSetupComplete = false;
  private configurationVersion = 0;
  private opened: Promise<void> | undefined;
  private writes: Promise<void> = Promise.resolve();
  constructor(
    private readonly portal: ManagedTunnelProcess,
    private readonly store: TunnelStore,
    private readonly home: string,
  ) {}
  private openConfiguration() {
    if (this.opened) return this.opened;
    const version = this.configurationVersion;
    this.opened = this.store.read().then(
      (saved) => {
        if (version === this.configurationVersion)
          this.configured = saved !== undefined;
      },
      () => {
        if (version === this.configurationVersion) this.configured = false;
      },
    );
    return this.opened;
  }
  private reconcile() {
    if (
      this.portal.status().state === PORTAL_STATES.FAILED &&
      !this.starting &&
      (this.state === REMOTE_ACCESS_STATE.STARTING ||
        this.state === REMOTE_ACCESS_STATE.ONLINE)
    ) {
      this.state = REMOTE_ACCESS_STATE.ERROR;
      this.url = null;
      this.connectorReady = false;
    }
  }
  private async refreshConfigured(current: () => boolean) {
    try {
      const configured = (await this.store.read()) !== undefined;
      if (current()) this.configured = configured;
    } catch {
      if (current()) this.configured = false;
    }
  }
  private writeSetup(setup: TunnelSetup, current: () => boolean) {
    const write = this.writes.then(async () => {
      if (!current()) return false;
      await this.store.write(setup);
      return true;
    });
    this.writes = write.then(
      () => {},
      () => {},
    );
    return write;
  }
  async status(): Promise<RemoteAccessStatus> {
    if (this.configurationVersion === 0) await this.openConfiguration();
    this.reconcile();
    const available =
      this.state === REMOTE_ACCESS_STATE.ONLINE && this.connectorReady;
    return {
      state: this.state,
      url: available ? this.url : null,
      inFlight: null,
      ready: available,
      draining: this.draining,
      configured:
        this.configured ||
        (this.state === REMOTE_ACCESS_STATE.STARTING &&
          this.startingSetupComplete),
    };
  }
  connectorReadiness(ready: boolean) {
    if (
      this.state === REMOTE_ACCESS_STATE.STARTING ||
      this.state === REMOTE_ACCESS_STATE.ONLINE
    ) {
      this.connectorReady = ready;
      this.connectorObserved = true;
    }
  }
  async enable(input: Partial<TunnelStartInput> = {}) {
    this.reconcile();
    if (
      this.state === REMOTE_ACCESS_STATE.STARTING ||
      this.state === REMOTE_ACCESS_STATE.ONLINE
    )
      return this.status();
    this.configurationVersion++;
    this.startingSetupComplete =
      input.publicUrl !== undefined && input.token !== undefined;
    const generation = ++this.generation;
    const current = () =>
      generation === this.generation &&
      this.state === REMOTE_ACCESS_STATE.STARTING;
    this.state = REMOTE_ACCESS_STATE.STARTING;
    this.url = null;
    this.connectorReady = false;
    this.connectorObserved = false;
    this.draining = false;
    this.starting = true;
    let opening: Promise<unknown> | undefined;
    try {
      await this.writes;
      const useSaved =
        input.publicUrl === undefined || input.token === undefined;
      let saved: TunnelSetup | undefined;
      if (useSaved) {
        try {
          saved = await this.store.read();
          this.configured = saved !== undefined;
        } catch (error) {
          this.configured = false;
          throw error;
        }
      }
      const publicUrl = input.publicUrl ?? saved?.publicUrl;
      const token = input.token ?? saved?.token;
      if (!publicUrl || !token)
        throw new Error('Missing remote access configuration');
      if (input.publicUrl !== undefined || input.token !== undefined) {
        try {
          const written = await this.writeSetup({ publicUrl, token }, current);
          if (written) this.configured = true;
          else await this.refreshConfigured(current);
        } catch (error) {
          await this.refreshConfigured(current);
          throw error;
        }
      }
      if (!current()) return this.status();
      opening = this.portal.start(this.home, { publicUrl, token });
      void opening.catch(() => {});
      await opening;
      if (!current()) return this.status();
      this.url = publicUrl;
      if (!this.connectorObserved) this.connectorReady = true;
      this.state = REMOTE_ACCESS_STATE.ONLINE;
    } catch (error) {
      if (!current()) return this.status();
      if (opening) await this.portal.stop().catch(() => {});
      this.url = null;
      this.connectorReady = false;
      this.state =
        failureCode(error) === PORTAL_TUNNEL_SIDECAR.ACQUISITION_ERROR
          ? REMOTE_ACCESS_STATE.BINARY_MISSING
          : REMOTE_ACCESS_STATE.ERROR;
    } finally {
      if (generation === this.generation) this.starting = false;
    }
    return this.status();
  }
  async disable() {
    this.generation++;
    if (
      this.state === REMOTE_ACCESS_STATE.OFF ||
      this.state === REMOTE_ACCESS_STATE.ERROR ||
      this.state === REMOTE_ACCESS_STATE.BINARY_MISSING
    )
      return this.status();
    this.draining = true;
    try {
      await this.portal.stop();
    } finally {
      this.draining = false;
    }
    if (this.portal.status().state === PORTAL_STATES.FAILED) {
      this.state = REMOTE_ACCESS_STATE.ERROR;
    } else {
      this.state = REMOTE_ACCESS_STATE.OFF;
      this.url = null;
    }
    this.connectorReady = false;
    return this.status();
  }
  async close() {
    this.generation++;
    this.draining = true;
    try {
      await this.portal.close();
    } finally {
      this.draining = false;
    }
    this.state = REMOTE_ACCESS_STATE.OFF;
    this.url = null;
    this.connectorReady = false;
  }
}
