import {
  buyerPortalLayout,
  buyerTunnelLayout,
} from '@gyblos/config/home-portal';
import {
  PORTAL_SIDECAR,
  PORTAL_TUNNEL_SIDECAR,
} from '@gyblos/protocol/buyer-api';
import {
  createDiagnosticLog,
  createDiagnostics,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';
import {
  acquireProcessLock,
  ensurePrivatePaymentPaths,
} from '@gyblos/runtime/private-file';

import { tunnelCode, tunnelCredential } from './portal-tunnel';
import { TUNNEL_CODES, type TunnelCode } from './portal-tunnel-constants';
import { launchConnectorWorker } from './portal-tunnel-launcher';
import { httpsOrigin } from './portal-tunnel-state';
import {
  PORTAL_ADDRESS_MODES,
  PORTAL_DEFAULTS,
  PORTAL_STARTUP_CODES,
} from './portal/constants';
import { BuyerPortalStartupError, startBuyerPortal } from './portal/startup';

interface ParentPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): unknown;
  postMessage(message: unknown): void;
}
export interface TunnelPortal {
  url: string;
  port: number;
  upstreamPort: number;
  force(): void;
  listenerDescriptor(): number | undefined;
  drain(): Promise<void>;
  close(): Promise<void>;
}
export interface TunnelConnector {
  exited: Promise<TunnelCode>;
  stop(): Promise<void>;
}
export type TunnelConnectorFactory = (
  token: string,
  environment: NodeJS.ProcessEnv,
  readiness: (ready: boolean) => void,
  listenerDescriptor: number | undefined,
) => TunnelConnector;
export interface TunnelPortalSidecarDependencies {
  start?: () => Promise<TunnelPortal>;
  launch?: TunnelConnectorFactory;
  program?: string;
  args?: string[];
  diagnosticSink?: DiagnosticSink;
}
type Environment = Readonly<Record<string, string | undefined>>;
export function desktopTunnelPortalOptions(
  environment: Environment,
  diagnosticSink: DiagnosticSink | undefined,
) {
  return {
    environment,
    upstreamPort: PORTAL_DEFAULTS.desktopUpstreamPort,
    addressMode: PORTAL_ADDRESS_MODES.CLOUDFLARE,
    diagnosticSink,
  };
}

type Log = ReturnType<typeof createDiagnosticLog>;
type TunnelLock = Awaited<ReturnType<typeof acquireProcessLock>>;
interface TunnelResources {
  lock: TunnelLock;
  portal?: TunnelPortal;
  connector?: TunnelConnector;
}
async function stopTunnelResources(
  resources: TunnelResources,
  cleanupFailed: () => void,
) {
  let failed = false;
  const record = () => {
    failed = true;
    cleanupFailed();
  };
  await resources.portal?.drain().catch(record);
  await resources.connector?.stop().catch(record);
  await resources.portal?.close().catch(record);
  await resources.lock.release().catch(record);
  return failed;
}
function launchTunnelConnector(
  port: ParentPort,
  environment: Environment,
  dependencies: TunnelPortalSidecarDependencies,
  token: string,
  program: string,
  listenerDescriptor: number | undefined,
  stopping: () => boolean,
  stop: () => void,
) {
  let ready = () => {};
  let connectorOnline = false;
  let connectorReady = false;
  let announced = false;
  const online = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const launch =
    dependencies.launch ??
    ((value, childEnv, readiness, descriptor) =>
      launchConnectorWorker(
        program,
        dependencies.args ?? [PORTAL_TUNNEL_SIDECAR.CONNECTOR_MODE],
        value,
        childEnv,
        readiness,
        descriptor,
      ));
  const connector = launch(
    token,
    { ...environment, ELECTRON_RUN_AS_NODE: '1' },
    (value) => {
      if (value) {
        connectorOnline = true;
        connectorReady = true;
        ready();
      } else if (connectorReady) connectorReady = false;
      if (announced && connectorReady === value)
        port.postMessage({
          kind: PORTAL_TUNNEL_SIDECAR.READY_STATE,
          ready: value,
        });
    },
    listenerDescriptor,
  );
  void connector.exited.then(() => {
    if (!connectorOnline || stopping()) return;
    connectorOnline = false;
    if (connectorReady) {
      connectorReady = false;
      if (announced)
        port.postMessage({
          kind: PORTAL_TUNNEL_SIDECAR.READY_STATE,
          ready: false,
        });
    }
    stop();
  });
  return {
    connector,
    online,
    announce() {
      announced = true;
    },
  };
}
async function openTunnel(
  port: ParentPort,
  environment: Environment,
  publicUrl: string,
  dependencies: TunnelPortalSidecarDependencies,
  sink: DiagnosticSink | undefined,
  stopping: () => boolean,
  stop: () => void,
  stopSignal: Promise<void>,
  cleanupFailed: () => void,
) {
  if (!httpsOrigin(publicUrl)) throw new Error(TUNNEL_CODES.OPTIONS);
  const layout = buyerTunnelLayout(environment);
  await ensurePrivatePaymentPaths({
    directory: layout.root,
    lock: layout.lock,
    state: layout.token,
    scan: layout.state,
  });
  const lock = await acquireProcessLock(layout.lock);
  let portal: TunnelPortal | undefined;
  let connector: TunnelConnector | undefined;
  try {
    const token = await tunnelCredential(
      layout,
      { ...environment },
      {
        persist: false,
      },
    );
    const start =
      dependencies.start ??
      (async (): Promise<TunnelPortal> =>
        startBuyerPortal(desktopTunnelPortalOptions(environment, sink)));
    portal = await start();
    if (stopping()) return { lock, portal };
    const program = dependencies.program ?? process.argv[1];
    if (!program) throw new Error(TUNNEL_CODES.STATE);
    const launched = launchTunnelConnector(
      port,
      environment,
      dependencies,
      token,
      program,
      portal.listenerDescriptor(),
      stopping,
      stop,
    );
    connector = launched.connector;
    await Promise.race([
      launched.online,
      stopSignal,
      connector.exited.then((exitCode) => {
        throw new Error(exitCode);
      }),
    ]);
    if (!stopping()) {
      port.postMessage({
        kind: PORTAL_SIDECAR.READY,
        url: portal.url,
        port: portal.port,
      });
      launched.announce();
    }
    return { lock, portal, connector };
  } catch (error) {
    await stopTunnelResources({ lock, portal, connector }, cleanupFailed);
    throw error;
  }
}
export async function runTunnelPortalSidecar(
  port: ParentPort,
  environment: Environment,
  publicUrl: string,
  exit: (code: number) => void,
  dependencies: TunnelPortalSidecarDependencies = {},
) {
  let stopping = false;
  let stop = () => {};
  const stopped = new Promise<void>((resolve) => {
    stop = resolve;
  });
  port.on('message', (event) => {
    if (event.data !== PORTAL_SIDECAR.STOP) return;
    stopping = true;
    stop();
  });
  let code = 0;
  const log = dependencies.diagnosticSink
    ? undefined
    : createDiagnosticLog(buyerPortalLayout(environment).diagnostics);
  const diagnostic = createDiagnostics({
    component: 'desktop-tunnel',
    operation: 'supervise',
    phases: ['lifecycle'],
    codes: [
      ...Object.values(TUNNEL_CODES),
      ...Object.values(PORTAL_STARTUP_CODES),
    ],
    sink: dependencies.diagnosticSink ?? log?.write ?? (() => {}),
  }).start();
  let opened: Awaited<ReturnType<typeof openTunnel>> | undefined;
  let primaryFailure = false;
  let failureCode: string | undefined;
  const cleanupFailure = () => {
    diagnostic.report({ phase: 'lifecycle', code: TUNNEL_CODES.STOP });
  };
  try {
    opened = await openTunnel(
      port,
      environment,
      publicUrl,
      dependencies,
      dependencies.diagnosticSink ?? log?.write,
      () => stopping,
      stop,
      stopped,
      cleanupFailure,
    );
    await stopped;
    if (!stopping && opened.connector) {
      const exitCode = await opened.connector.exited;
      throw new Error(exitCode);
    }
  } catch (error) {
    primaryFailure = true;
    code = 1;
    diagnostic.report({ phase: 'lifecycle', code: tunnelCode(error) });
    failureCode =
      error instanceof BuyerPortalStartupError ? error.code : tunnelCode(error);
  } finally {
    let cleanupFailed = false;
    if (opened)
      cleanupFailed = await stopTunnelResources(opened, cleanupFailure);
    const failed = () => {
      cleanupFailed = true;
      cleanupFailure();
    };
    await log?.close().catch(failed);
    if (cleanupFailed && !primaryFailure) code = 1;
    if (failureCode)
      try {
        port.postMessage({ kind: PORTAL_SIDECAR.ERROR, code: failureCode });
      } catch {}
    exit(code);
  }
}
