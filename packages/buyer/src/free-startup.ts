// Starts the isolated free buyer using local role identity and selection policy, without paid bootstrap.
import {
  BUYER_RELAY_ONLY_ENV,
  FREE_OUTPUT_TOKENS,
  TRANSPORT_LIMITS,
} from '@gyblos/config';
import type {
  BuyerApiKeyOperation,
  BuyerApiKeys,
  ConfirmKeyCharge,
} from '@gyblos/node/buyer-api-keys';
import type { BuyerChannelClose } from '@gyblos/node/buyer-channels';
import { withBuyerRuntime } from '@gyblos/node/buyer-runtime';
import { uploadObservationBuffer } from '@gyblos/node/receipt-uploader-startup';
import type { createBuyerReceiptRuntime } from '@gyblos/node/receipts';
import { loadRole, nodeSecret, type RoleConfig } from '@gyblos/node/roles';
import {
  createLocalTelemetry,
  loadLocalTelemetry,
} from '@gyblos/node/telemetry-startup';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { P2P_ROLES, REASONING_LEVELS } from '@gyblos/protocol/constants';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import type { TelemetrySink } from '@gyblos/protocol/telemetry';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';
import { bindEndpoint } from '@gyblos/transport-iroh/endpoint';

import { loadBuyerSelectionConfig } from './buyer-config-file';
import { catalogSettingsFor } from './catalog-routes';
import { ownedChat, type OwnedChat } from './chat-owned';
import {
  BUYER_SELECTION_CODES,
  FREE_BUYER_STARTUP,
  type FreeBuyerStartupReason,
} from './constants';
import { configuredBuyerAccess } from './desktop-api';
import { executeBuyerFree, type FreeBuyerDependencies } from './free-execution';
import { startFreeBuyerHttp, type ChatErrorClassifier } from './free-http';
import { buyerReceipts } from './free-receipt-runtime';
import { freeBuyerDependencies } from './free-selection';
import type { ChatResult } from './free-sse';
import type { RoutedModel } from './model-routes';
import { BuyerSelectionError } from './selection-config';
import {
  mergeSelectionOverrides,
  selectionStateReason,
  unknownPinnedSeller,
  type SelectionOverrides,
} from './selection-overrides';
import { prepareConfiguredBuyerSelection } from './selection-runtime';
import type { SellerFailureReporter } from './seller-failures';
import { withBuyerDiagnostics } from './startup-diagnostics';

// A host composition seam: transports, admission and quote verification remain in existing modules.
export type BuyerExecutionFactory = (context: {
  prepared: Awaited<ReturnType<typeof buyerSelection>>;
  role: RoleConfig;
  endpoint: Awaited<ReturnType<typeof bindEndpoint>>;
  relayOnly: boolean;
  dependencies: FreeBuyerDependencies;
  diagnostics?: DiagnosticSink;
}) => Promise<{
  execute(
    input: FreeExecutionBuildInput,
    signal: AbortSignal,
    onDelta?: (text: string, requestDigest?: string) => Promise<void>,
    // The model the request named, when the endpoint serves several.
    model?: RoutedModel,
    permission?: BuyerApiKeyOperation,
  ): Promise<ChatResult>;
  sellerChoice?: boolean;
  preparePaidChat?: () => Promise<void>;
  prepareChannel?: (
    choice: BuyerSellerChoice,
    signal: AbortSignal,
  ) => Promise<void>;
  inspectChannel?: import('./channel-eligibility-http').InspectBuyerChannel;
  reconcilePool?: () => Promise<void>;
  closeChannel?(
    nodeId: string,
    signal: AbortSignal,
  ): Promise<BuyerChannelClose>;
  token?: string;
  apiKeys?: BuyerApiKeys;
  bindKeysBlocked?(blocked: () => Promise<boolean>): void;
  confirmKeyCharge?: ConfirmKeyCharge;
  requestMs?: number;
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
export class FreeBuyerStartupError extends Error {
  constructor(readonly reason: FreeBuyerStartupReason) {
    super(reason);
    this.name = 'FreeBuyerStartupError';
  }
}
export const refuse = (reason: FreeBuyerStartupReason): never => {
  throw new FreeBuyerStartupError(reason);
};

export async function buyerRole() {
  try {
    return await loadRole(P2P_ROLES.BUYER);
  } catch (error) {
    return refuse(
      (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? FREE_BUYER_STARTUP.ROLE_MISSING
        : FREE_BUYER_STARTUP.ROLE_INVALID,
    );
  }
}
async function selectionConfig() {
  try {
    return await loadBuyerSelectionConfig(process.env);
  } catch (error) {
    if (
      error instanceof BuyerSelectionError &&
      (error.code === BUYER_SELECTION_CODES.SESSION_REQUIRED ||
        error.code === BUYER_SELECTION_CODES.DEPOSIT_MINIMUM ||
        error.code === BUYER_SELECTION_CODES.CHANNEL_ID_RETIRED ||
        error.code === BUYER_SELECTION_CODES.TOTAL_DEPOSIT_RETIRED)
    )
      return refuse(error.code);
    return refuse(FREE_BUYER_STARTUP.SELECTION_INVALID);
  }
}
export async function buyerSelection(overrides?: SelectionOverrides) {
  const config =
    (await selectionConfig()) ?? refuse(FREE_BUYER_STARTUP.SELECTION_MISSING);
  const merged = mergeSelectionOverrides(config, overrides);
  if (unknownPinnedSeller(merged, overrides))
    return refuse(FREE_BUYER_STARTUP.SELLER_UNKNOWN);
  try {
    return await prepareConfiguredBuyerSelection(process.env, merged);
  } catch (error) {
    return refuse(selectionStateReason(error));
  }
}
function freeChat(
  request: Awaited<ReturnType<typeof buyerSelection>>['config']['request'],
  url: string,
) {
  return ownedChat(request.selection.modelId, request.maxTokens, '0', url);
}
export async function listenOrRefuse<T>(listen: () => Promise<T>) {
  try {
    return await listen();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE')
      refuse(FREE_BUYER_STARTUP.PORT_IN_USE);
    throw error;
  }
}
export async function buyerNodeSecret() {
  try {
    return await nodeSecret(P2P_ROLES.BUYER);
  } catch {
    return refuse(FREE_BUYER_STARTUP.NODE_KEY);
  }
}

// Stop admission and bound draining before the endpoint closes; only then release payment journals.
async function closeBuyerResources(
  receipts: ReturnType<typeof createBuyerReceiptRuntime> | undefined,
  endpoint: Awaited<ReturnType<typeof bindEndpoint>>,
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
        await endpoint.close();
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
  port?: number,
  execution?: Awaited<ReturnType<BuyerExecutionFactory>>,
  role?: RoleConfig,
  diagnostics?: DiagnosticSink,
  contextTokens?: FreeBuyerDependencies['contextTokens'],
) {
  const { request, models, session, discovery, catalogModels } = config;
  return listenOrRefuse(() =>
    startFreeBuyerHttp(
      (input, signal, _onDelta, model, permission) =>
        run(input, signal, undefined, model, permission),
      {
        sellerChoice: execution?.sellerChoice,
        parallel: TRANSPORT_LIMITS.maxConcurrent,
        paidAuto: discovery?.paidAuto,
        selection: request.selection,
        maxTokens: request.maxTokens,
        ...(models ? { models } : {}),
        ...(catalogModels && discovery
          ? catalogSettingsFor(request, discovery, diagnostics)
          : {}),
        ...(contextTokens ? { contextTokens } : {}),
        // The selected execution policy, not its price, determines admission after capability validation.
        tools: true,
      },
      {
        port,
        stream: run,
        apiKeys: execution?.apiKeys,
        diagnostics,
        ...configuredBuyerAccess(
          request,
          role,
          execution?.token,
          session,
          config,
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
  request: Awaited<ReturnType<typeof buyerSelection>>['config']['request'],
  receipts: ReturnType<typeof createBuyerReceiptRuntime>,
  endpoint: Awaited<ReturnType<typeof bindEndpoint>>,
  telemetry: ReturnType<typeof createLocalTelemetry>,
  execution?: Awaited<ReturnType<BuyerExecutionFactory>>,
) {
  return {
    url: host.url,
    pauseWhenIdle: host.pauseWhenIdle,
    chat: execution?.chat(host.url) ?? freeChat(request, host.url),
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

async function startOwnedFreeBuyer(
  options: {
    bind?: typeof bindEndpoint;
    port?: number;
    telemetry?: TelemetrySink;
    onSellerFailure?: SellerFailureReporter;
    execution?: BuyerExecutionFactory;
  } & SelectionOverrides = {},
  diagnostics?: DiagnosticSink,
) {
  const telemetryEnabled = await loadLocalTelemetry(process.env);
  const role = await buyerRole();
  if (role.role !== P2P_ROLES.BUYER)
    return refuse(FREE_BUYER_STARTUP.NOT_BUYER);
  const prepared = await buyerSelection(options);
  const { request } = prepared.config;
  checkFreeRequest(request);
  const relayOnly = process.env[BUYER_RELAY_ONLY_ENV] === '1';
  const endpoint = await (options.bind ?? bindEndpoint)(
    await buyerNodeSecret(),
    {
      relayOnly,
      http: false,
      bindAddress: relayOnly ? undefined : process.env.GYBLOS_IROH_BIND,
      externalAddress: process.env.GYBLOS_IROH_EXTERNAL_ADDR || undefined,
    },
  );
  const { telemetry, uploads } = buyerTelemetry(
    telemetryEnabled,
    request.network,
    options.telemetry,
  );
  let receipts: ReturnType<typeof createBuyerReceiptRuntime> | undefined;
  let execution: Awaited<ReturnType<BuyerExecutionFactory>> | undefined;
  try {
    if (endpoint.id().toString() !== role.nodeId)
      refuse(FREE_BUYER_STARTUP.NODE_KEY);
    receipts = buyerReceipts(endpoint, role.nodeId, relayOnly, uploads);
    const dependencies = freeBuyerDependencies(prepared, {
      receipts,
      telemetry: telemetry.sink,
      onSellerFailure: options.onSellerFailure,
      endpoint,
      buyer: role.buyer,
      relayOnly,
      // Free-only requests may run side by side, each on its own seller; paid modes admit their own.
      parallel: options.execution ? 1 : TRANSPORT_LIMITS.maxConcurrent,
    });
    execution = await options.execution?.({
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
    const host = await buyerHttp(
      run,
      prepared.config,
      options.port,
      execution,
      role,
      diagnostics,
      dependencies.contextTokens,
    );
    return buyerHost(host, request, receipts, endpoint, telemetry, execution);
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
  await buyerRole();
  return withBuyerRuntime(process.env, () =>
    withBuyerDiagnostics((diagnostics) =>
      startOwnedFreeBuyer(options, diagnostics),
    ),
  );
}
