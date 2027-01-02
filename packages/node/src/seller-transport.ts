import { LOCALHOST, PORTS, TRANSPORT_TIMEOUTS } from '@gyblos/config';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import type { SellerEndpoint } from '@gyblos/protocol/peer';
import { DIAGNOSTIC_OUTCOMES } from '@gyblos/runtime/constants';
import {
  createDiagnostics,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';
import { bindHttpsSeller } from '@gyblos/transport-https';
import type { BatchChannelService } from '@gyblos/transport-iroh/batch-server';
import type { ControlService } from '@gyblos/transport-iroh/control-server';
import {
  bindEndpoint,
  endpointProtocols,
  irohTicket,
  waitForHomeRelay,
  type BindEndpointOptions,
} from '@gyblos/transport-iroh/endpoint';
import type { FreeExecutionService } from '@gyblos/transport-iroh/free-server';
import { serveIroh } from '@gyblos/transport-iroh/iroh-server';
import type { ReceiptService } from '@gyblos/transport-iroh/receipt-service';

import {
  SELLER_LISTENER_DIAGNOSTICS as LISTEN,
  NODE_ERROR_CODES,
  SELLER_TRANSPORT_MODES,
} from './constants';
import { NodeError } from './errors';
import type { SellerLimits } from './node-config-limits';
import { nodeSecret, peerIdentity } from './roles';
import { loadSellerTls, type SellerSettings } from './seller-settings';
import { configuredWelcome } from './welcome-promotion';

export function serveSellerTransport(
  endpoint: SellerEndpoint | readonly SellerEndpoint[],
  services: {
    control?: ControlService;
    receipts?: ReceiptService;
    free: FreeExecutionService | undefined;
    batchSessions?: BatchChannelService;
  },
  options: {
    relayOnly: boolean;
    limits: Pick<
      SellerLimits,
      'transport' | 'maxFreeBuyers' | 'maxConcurrentRequests'
    >;
    onListenerEnd?: (endpoint: SellerEndpoint) => void;
  },
) {
  return serveIroh(
    endpoint,
    `http://${LOCALHOST}:${PORTS.seller}`,
    options.relayOnly,
    services.control,
    services.free,
    options.limits.transport,
    services.receipts,
    services.batchSessions?.blockWindow
      ? {
          ...services.batchSessions,
          blockWindow: Math.min(
            services.batchSessions.blockWindow,
            options.limits.maxConcurrentRequests ?? 1,
            options.limits.transport.maxConcurrent,
          ),
        }
      : services.batchSessions,
    options.onListenerEnd,
  );
}

function listenerDiagnostics(sink?: DiagnosticSink) {
  const report = createDiagnostics({
    component: LISTEN.component,
    operation: LISTEN.operation,
    phases: [LISTEN.startup, LISTEN.runtime, LISTEN.cleanup],
    codes: [
      NODE_ERROR_CODES.SELLER_HTTPS_OFFLINE,
      NODE_ERROR_CODES.SELLER_RELAY_OFFLINE,
      LISTEN.cleanupCode,
    ],
    sink,
  });
  return {
    ...report,
    cleanupFailed: () =>
      report.start().report({
        phase: LISTEN.cleanup,
        code: LISTEN.cleanupCode,
        outcome: DIAGNOSTIC_OUTCOMES.CLEANUP_FAILURE,
      }),
  };
}

async function startIroh(
  secret: number[],
  settings: SellerSettings,
  services: BindEndpointOptions,
  bind: typeof bindEndpoint,
  cleanupFailed: () => void,
) {
  const endpoint = await bind(secret, {
    ...services,
    relayOnly: settings.relayOnly,
    bindAddress: settings.irohBind,
    externalAddress: settings.irohExternalAddress,
    relayEnvironment: settings.relayEnvironment,
  });
  try {
    await waitForHomeRelay(
      endpoint,
      TRANSPORT_TIMEOUTS.connectMs,
      cleanupFailed,
    );
    return endpoint;
  } catch (cause) {
    await endpoint.close().catch(cleanupFailed);
    throw new NodeError(NODE_ERROR_CODES.SELLER_RELAY_OFFLINE, { cause });
  }
}

async function startHttps(
  settings: SellerSettings,
  identity: Awaited<ReturnType<typeof peerIdentity>>,
  services: BindEndpointOptions,
) {
  const { https, transportMode } = settings;
  if (!https) return undefined;
  const tls = await loadSellerTls(process.env, https.origin);
  return bindHttpsSeller({
    ...https,
    ...tls,
    ...identity,
    alpns: endpointProtocols(services),
    limits: settings.limits.transport,
  }).catch((cause: unknown) => {
    if (transportMode === SELLER_TRANSPORT_MODES.BOTH) return undefined;
    throw new NodeError(NODE_ERROR_CODES.SELLER_HTTPS_OFFLINE, { cause });
  });
}

function sellerRoutes(
  settings: SellerSettings,
  https: SellerEndpoint | undefined,
  iroh: Awaited<ReturnType<typeof bindEndpoint>> | undefined,
  report: ReturnType<typeof listenerDiagnostics>,
) {
  const { BOTH, HTTPS, IROH } = SELLER_TRANSPORT_MODES;
  const { SELLER_HTTPS_OFFLINE, SELLER_RELAY_OFFLINE } = NODE_ERROR_CODES;
  if (settings.transportMode === BOTH && (!iroh || !https))
    report.start().report({
      phase: LISTEN.startup,
      code: https ? SELLER_RELAY_OFFLINE : SELLER_HTTPS_OFFLINE,
    });
  const address = iroh?.addr();
  const ticket = address ? irohTicket(address) : undefined;
  let failure: NodeError | undefined;
  const routes = {
    get mode() {
      if (https) return iroh ? BOTH : HTTPS;
      return iroh ? IROH : undefined;
    },
    get httpsOrigin() {
      return https ? settings.https?.origin : undefined;
    },
    get offerTicket() {
      return iroh ? ticket : undefined;
    },
    get info() {
      return {
        relayUrl: iroh && address ? address.relayUrl() : null,
        directAddresses:
          iroh && address && !settings.relayOnly
            ? address.directAddresses()
            : [],
      };
    },
    get failure() {
      return failure;
    },
    changed: () => {},
    retire(endpoint: SellerEndpoint) {
      if (endpoint !== iroh && endpoint !== https) return;
      const code =
        endpoint === iroh ? SELLER_RELAY_OFFLINE : SELLER_HTTPS_OFFLINE;
      if (endpoint === iroh) iroh = undefined;
      else https = undefined;
      if (!iroh && !https) failure = new NodeError(code);
      report.start().report({ phase: LISTEN.runtime, code });
      routes.changed();
    },
  };
  return routes;
}

export async function bindSellerEndpoint(
  settings: SellerSettings,
  nodeId: string,
  sellsSessions: boolean,
  bind: typeof bindEndpoint = bindEndpoint,
  sink: DiagnosticSink,
  blockWindow?: boolean,
) {
  const secret = await nodeSecret(P2P_ROLES.SELLER);
  const identity = await peerIdentity(secret);
  if (identity.nodeId !== nodeId)
    throw new NodeError(NODE_ERROR_CODES.INVALID_ROLE_CONFIGURATION);
  const services = {
    http: false,
    control: true,
    freeExecution: true,
    batchSessions: sellsSessions,
    batchBlocks: sellsSessions,
    blockWindow,
    receipts: true,
  };
  const endpoints: SellerEndpoint[] = [];
  const report = listenerDiagnostics(sink);
  const serving = {
    close: async () => {
      const closed = await Promise.allSettled(
        endpoints.map(async (endpoint) => endpoint.close()),
      );
      const failure = closed.find((result) => result.status === 'rejected');
      if (failure) throw failure.reason;
    },
  };
  try {
    const { https, transportMode } = settings;
    const listener = await startHttps(settings, identity, services);
    if (listener) endpoints.push(listener);
    const httpsOrigin = endpoints.length ? https?.origin : undefined;
    const iroh =
      transportMode === SELLER_TRANSPORT_MODES.HTTPS
        ? undefined
        : await startIroh(
            secret,
            settings,
            services,
            bind,
            report.cleanupFailed,
          ).catch((error: unknown) => {
            if (!httpsOrigin) throw error;
            return undefined;
          });
    if (iroh) {
      endpoints.push(iroh);
      if (iroh.id().toString() !== nodeId)
        throw new NodeError(NODE_ERROR_CODES.INVALID_ROLE_CONFIGURATION);
    }
    return {
      endpoints,
      cleanupFailed: report.cleanupFailed,
      routes: sellerRoutes(settings, listener, iroh, report),
      nodeSigner: identity.signer,
      welcome: configuredWelcome(
        settings.chain.caip2,
        nodeId,
        identity.signer,
        sink,
      ),
      serving,
    };
  } catch (error) {
    await serving.close().catch(report.cleanupFailed);
    throw error;
  }
}
