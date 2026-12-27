// Starts the isolated free buyer using local role identity and selection policy, without paid bootstrap.
import {
  BUYER_LIMITS,
  BUYER_RELAY_ONLY_ENV,
  FREE_OUTPUT_TOKENS,
} from '@gyblos/config';
import {
  BUYER_AUTH_KEYS,
  BUYER_AUTH_ORIGIN,
  BUYER_AUTH_REQUIRED,
} from '@gyblos/config/buyer-auth';
import { BUYER_TRANSPORT, buyerTransport } from '@gyblos/config/network';
import type {
  BuyerApiKeyOperation,
  BuyerApiKeys,
  ConfirmKeyCharge,
  KeyFollowUp,
} from '@gyblos/node/buyer-api-keys';
import type { BuyerChannelClose } from '@gyblos/node/buyer-channels';
import { withBuyerRuntime } from '@gyblos/node/buyer-runtime';
import {
  createHttpsBuyer,
  peerIdentity,
  routeBuyerPeers,
} from '@gyblos/node/peer';
import { uploadObservationBuffer } from '@gyblos/node/receipt-uploader-startup';
import type { createBuyerReceiptRuntime } from '@gyblos/node/receipts';
import type { RoleConfig } from '@gyblos/node/roles';
import {
  createLocalTelemetry,
  loadLocalTelemetry,
} from '@gyblos/node/telemetry-startup';
import { P2P_ROLES, REASONING_LEVELS } from '@gyblos/protocol/constants';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import type { BuyerEndpoint } from '@gyblos/protocol/peer';
import type { TelemetrySink } from '@gyblos/protocol/telemetry';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';
import { bindEndpoint } from '@gyblos/transport-iroh/endpoint';

import { ownedChat, type OwnedChat } from './chat-owned';
import { FREE_BUYER_STARTUP } from './constants';
import { configuredBuyerAccess } from './desktop-api';
import { withinCredit } from './free-context';
import { executeBuyerFree, type FreeBuyerDependencies } from './free-execution';
import { startFreeBuyerHttp, type ChatErrorClassifier } from './free-http';
import { buyerReceipts } from './free-receipt-runtime';
import { closeBuyerEndpoint, freeBuyerDependencies } from './free-selection';
import type { ChatDelta, ChatResult } from './free-sse';
import { servedCatalog } from './known-routes';
import type { KnownAnswers } from './known-sellers';
import type { RoutedModel } from './model-routes';
import { pinnedFallback } from './pinned-policy';
import { sessionRequest } from './profile-login';
import { buyerProfile } from './profile-session';
import { routedRpc } from './rpc-route';
import type { SelectionOverrides } from './selection-overrides';
import type { SellerFailureReporter } from './seller-failures';
import { sessionAccess, startWithBuyerAccess } from './session-access';
import type { BuyerRuntimePorts } from './session-requirements';
import { withBuyerDiagnostics } from './startup-diagnostics';
import {
  buyerNodeSecret,
  buyerRole,
  buyerSelection,
  endpointToken,
  listenOrRefuse,
  refuse,
} from './startup-refusal';

// A host composition seam: transports, admission and quote verification remain in existing modules.
export type BuyerExecutionFactory = (context: {
  sessionAccess?: BuyerRuntimePorts['sessionAccess'];
  rpcFetch?: BuyerRuntimePorts['rpcFetch'];
  prepared: Awaited<ReturnType<typeof buyerSelection>>;
  role: RoleConfig;
  endpoint: BuyerEndpoint;
  relayOnly: boolean;
  dependencies: FreeBuyerDependencies;
  diagnostics?: DiagnosticSink;
}) => Promise<{
  execute(
    input: FreeExecutionBuildInput,
    signal: AbortSignal,
    onDelta?: ChatDelta,
    // The model the request named, when the endpoint serves several.
    model?: RoutedModel,
    permission?: BuyerApiKeyOperation,
  ): Promise<ChatResult>;
  sellerChoice?: boolean;
  known?: KnownAnswers;
  preparePaidChat?: () => Promise<void>;
  prepareChannel?: import('./channel-eligibility-http').PrepareBuyerChannel;
  inspectChannel?: import('./channel-eligibility-http').InspectBuyerChannel;
  reconcilePool?: () => Promise<void>;
  closeChannel?(
    nodeId: string,
    signal: AbortSignal,
  ): Promise<BuyerChannelClose>;
  token?: string;
  apiKeys?: BuyerApiKeys;
  bindKeysBlocked?: import('./api-key-follow-up').BindKeyReview;
  confirmKeyCharge?: ConfirmKeyCharge;
  keyFollowUp?: KeyFollowUp;
  requestMs?: number;
  parallel?: number;
  classify?: ChatErrorClassifier;
  chat(url: string): OwnedChat;
  drain?(): Promise<unknown>;
  close(): Promise<void>;
  inspect?(
    digest: string,
    signal?: AbortSignal,
  ): Promise<{ chargedAtomic: string; refundedAtomic: string } | undefined>;
}>;

// A startup refusal with a static reason; it never carries paths or file contents.
export {
  buyerNodeSecret,
  buyerRole,
  buyerSelection,
  FreeBuyerStartupError,
  listenOrRefuse,
  refuse,
} from './startup-refusal';
function freeChat(
  {
    selection,
    maxTokens,
  }: Awaited<ReturnType<typeof buyerSelection>>['config']['request'],
  url: string,
  token: string,
) {
  return ownedChat(selection.modelId, maxTokens, '0', url, token);
}

// Stop admission and bound draining before the endpoint closes; only then release payment journals.
async function closeBuyerResources(
  receipts: ReturnType<typeof createBuyerReceiptRuntime> | undefined,
  endpoint: BuyerEndpoint,
  telemetry: ReturnType<typeof createLocalTelemetry>,
  host?: Pick<Awaited<ReturnType<typeof startFreeBuyerHttp>>, 'close'>,
  execution?: Awaited<ReturnType<BuyerExecutionFactory>>,
) {
  try {
    try {
      await host?.close();
    } finally {
      await execution?.drain?.();
    }
  } finally {
    try {
      await receipts?.close();
    } finally {
      try {
        await closeBuyerEndpoint(endpoint);
      } finally {
        try {
          await execution?.close();
        } finally {
          await telemetry.close();
        }
      }
    }
  }
}

function buyerHttp(
  run: Awaited<ReturnType<BuyerExecutionFactory>>['execute'],
  config: Awaited<ReturnType<typeof buyerSelection>>['config'],
  token: string,
  port?: number,
  execution?: Awaited<ReturnType<BuyerExecutionFactory>>,
  role?: RoleConfig,
  diagnostics?: DiagnosticSink,
  contextTokens?: FreeBuyerDependencies['contextTokens'],
  ports: BuyerRuntimePorts = {},
) {
  const { request, models, session, discovery } = config;
  return listenOrRefuse(() =>
    startFreeBuyerHttp(
      (input, signal, _onDelta, model, permission) =>
        run(input, signal, undefined, model, permission),
      {
        sellerChoice: execution?.sellerChoice,
        pinnedNodeId: pinnedFallback(config) ? undefined : config.pinnedNodeId,
        parallel: execution?.parallel ?? BUYER_LIMITS.maxConcurrent,
        paidAuto: discovery?.paidAuto,
        paidAnswers: session !== undefined && request.maxAtomic !== '0',
        selection: request.selection,
        maxTokens: request.maxTokens,
        ...(models ? { models } : {}),
        ...servedCatalog(config, diagnostics, execution?.known),
        contextTokens: withinCredit(contextTokens, ports.sessionAccess),
        // The selected execution policy, not its price, determines admission after capability validation.
        tools: true,
      },
      {
        port,
        stream: run,
        apiKeys: execution?.apiKeys,
        diagnostics,
        onRequestTiming: ports.onRequestTiming,
        onSellerWait: ports.onSellerWait,
        sessionAccess: ports.sessionAccess,
        ...configuredBuyerAccess(
          request,
          execution?.token ? role : undefined,
          token,
          session,
          config,
          ports.rpcFetch,
        ),
        requestMs: execution?.requestMs,
        classify: execution?.classify,
        preparePaidChat: execution?.preparePaidChat,
        prepareChannel: execution?.prepareChannel,
        reconcilePool: execution?.reconcilePool,
        inspectChannel: execution?.inspectChannel,
      },
    ),
  );
}

function buyerHost(
  host: Awaited<ReturnType<typeof startFreeBuyerHttp>>,
  chat: OwnedChat,
  receipts: ReturnType<typeof createBuyerReceiptRuntime>,
  endpoint: BuyerEndpoint,
  telemetry: ReturnType<typeof createLocalTelemetry>,
  execution?: Awaited<ReturnType<BuyerExecutionFactory>>,
) {
  return {
    url: host.url,
    pauseWhenIdle: host.pauseWhenIdle,
    chat,
    closeChannel: execution?.closeChannel,
    receipts: receipts.health,
    telemetry: telemetry.health,
    close: () =>
      closeBuyerResources(receipts, endpoint, telemetry, host, execution),
    inspectAndClose: execution?.inspect
      ? async (digest: string, signal?: AbortSignal) => {
          try {
            await host.close();
            return await execution?.inspect?.(digest, signal);
          } finally {
            await closeBuyerResources(
              receipts,
              endpoint,
              telemetry,
              undefined,
              execution,
            );
          }
        }
      : undefined,
  };
}

export type BuyerHost = ReturnType<typeof buyerHost>;

function checkFreeRequest(
  request: Awaited<ReturnType<typeof buyerSelection>>['config']['request'],
) {
  if (request.maxTokens > FREE_OUTPUT_TOKENS.max)
    refuse(FREE_BUYER_STARTUP.MAX_TOKENS);
  if (
    request.reasoning !== REASONING_LEVELS.OFF ||
    request.lowestReasoning !== null
  )
    refuse(FREE_BUYER_STARTUP.REASONING);
}
// Buyer-only events (unserved demand, refusals, failures, experienced latency) feed the uploader.
function buyerTelemetry(enabled: boolean, caip2: string, sink?: TelemetrySink) {
  const observations = uploadObservationBuffer(process.env, caip2);
  const telemetry = createLocalTelemetry({
    enabled,
    environment: process.env,
    role: P2P_ROLES.BUYER,
    sink,
    observers: observations ? [observations.sink] : [],
  });
  return { telemetry, uploads: { caip2, observations } };
}

type StartOwnedOptions = {
  bind?: typeof bindEndpoint;
  port?: number;
  telemetry?: TelemetrySink;
  onSellerFailure?: SellerFailureReporter;
  execution?: BuyerExecutionFactory;
} & SelectionOverrides &
  BuyerRuntimePorts;

async function startOwnedFreeBuyer(
  options: StartOwnedOptions,
  role: Extract<RoleConfig, { role: typeof P2P_ROLES.BUYER }>,
  diagnostics?: DiagnosticSink,
) {
  const telemetryEnabled = await loadLocalTelemetry(process.env);
  const prepared = await buyerSelection(options, options.recoveryOnly);
  prepared.buyerAccessToken = options.buyerAccessToken;
  const { request } = prepared.config;
  checkFreeRequest(request);
  const relayOnly = process.env[BUYER_RELAY_ONLY_ENV] === '1';
  const mode = buyerTransport(process.env);
  const secret = await buyerNodeSecret();
  const identity = await peerIdentity(secret);
  if (identity.nodeId !== role.nodeId) refuse(FREE_BUYER_STARTUP.NODE_KEY);
  const bind = () =>
    (options.bind ?? bindEndpoint)(secret, {
      relayOnly,
      http: false,
      bindAddress: relayOnly ? undefined : process.env.GYBLOS_IROH_BIND,
      externalAddress: process.env.GYBLOS_IROH_EXTERNAL_ADDR || undefined,
    });
  const native =
    mode === BUYER_TRANSPORT.IROH ||
    (mode === BUYER_TRANSPORT.AUTO &&
      (options.bind ||
        process.env.GYBLOS_IROH_BIND ||
        process.env.GYBLOS_IROH_EXTERNAL_ADDR))
      ? await bind()
      : undefined;
  if (native && native.id().toString() !== role.nodeId) {
    await native.close();
    refuse(FREE_BUYER_STARTUP.NODE_KEY);
  }
  const endpoint = routeBuyerPeers(
    mode,
    createHttpsBuyer(identity),
    bind,
    native,
  );
  const { telemetry, uploads } = buyerTelemetry(
    telemetryEnabled,
    request.network,
    options.telemetry,
  );
  let receipts: ReturnType<typeof createBuyerReceiptRuntime> | undefined;
  let execution: Awaited<ReturnType<BuyerExecutionFactory>> | undefined;
  try {
    receipts = buyerReceipts(
      endpoint,
      role.nodeId,
      identity.signer,
      relayOnly,
      uploads,
    );
    const dependencies = freeBuyerDependencies(prepared, {
      receipts,
      telemetry: telemetry.sink,
      onSellerFailure: options.onSellerFailure,
      endpoint,
      buyer: role.buyer,
      relayOnly,
      // Free-only requests may run side by side, each on its own seller; paid modes admit their own.
      parallel: options.execution ? 1 : BUYER_LIMITS.maxConcurrent,
    });
    execution = await options.execution?.({
      sessionAccess: options.sessionAccess,
      rpcFetch: options.rpcFetch,
      prepared,
      role,
      endpoint,
      relayOnly,
      dependencies,
      diagnostics,
    });
    const run: Awaited<ReturnType<BuyerExecutionFactory>>['execute'] =
      execution?.execute ??
      ((input, signal, onDelta, model) =>
        executeBuyerFree(input, dependencies, signal, onDelta, model));
    const token = execution?.token ?? (await endpointToken());
    const host = await buyerHttp(
      run,
      prepared.config,
      token,
      options.port,
      execution,
      role,
      diagnostics,
      dependencies.contextTokens,
      options,
    );
    const chat =
      execution?.chat(host.url) ?? freeChat(request, host.url, token);
    return buyerHost(host, chat, receipts, endpoint, telemetry, execution);
  } catch (error) {
    await closeBuyerResources(
      receipts,
      endpoint,
      telemetry,
      undefined,
      execution,
    );
    throw error;
  }
}

// All executable modes sharing this home take the same lifetime owner before any financial factory.
export async function startFreeBuyer(
  options: Parameters<typeof startOwnedFreeBuyer>[0] = {},
) {
  const role = await buyerRole();
  if (role.role !== P2P_ROLES.BUYER)
    return refuse(FREE_BUYER_STARTUP.NOT_BUYER);
  return withBuyerRuntime(process.env, () =>
    withBuyerDiagnostics((diagnostics) => {
      const start = (ports: BuyerRuntimePorts) =>
        startOwnedFreeBuyer({ ...options, ...ports }, role, diagnostics);
      if (options.recoveryOnly)
        return start({
          sessionAccess: {
            check: async () => false,
            valid: () => false,
            watch: () => () => {},
          },
          buyerAccessToken: () => undefined,
        });
      if (!BUYER_AUTH_REQUIRED && !BUYER_AUTH_KEYS.length) return start({});
      if (!BUYER_AUTH_KEYS.length)
        return refuse(FREE_BUYER_STARTUP.LOGIN_REQUIRED);
      const profile = buyerProfile(process.env, role.nodeId, BUYER_AUTH_KEYS);
      return startWithBuyerAccess(
        sessionAccess(profile, sessionRequest(BUYER_AUTH_ORIGIN, role.nodeId)),
        (ports) => start({ ...ports, rpcFetch: routedRpc(role, diagnostics) }),
      );
    }),
  );
}
