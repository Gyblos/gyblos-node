// Starts the P2P seller: warms its engines, signs public records and serves the Iroh bridge, warming late
// offers in the background. Paid offers need a caller-supplied payment server, else they refuse
// startup. Tears everything down in reverse order on failure.

import { DIAGNOSTICS, ROLE_FILES, SELLER_DISCOVERY } from '@gyblos/config';
import type { SolanaNetwork } from '@gyblos/config/network';
import { FreeSellerLedger } from '@gyblos/core/free-admission';
import type { BuyerAuthKey } from '@gyblos/protocol/buyer-auth';
import {
  CONTROL_CODES,
  OFFER_PRICING_KINDS,
  P2P_ROLES,
} from '@gyblos/protocol/constants';
import type { SignedPublicV2 } from '@gyblos/protocol/control-types';
import { ControlError } from '@gyblos/protocol/control-validation';
import type { Signer } from '@gyblos/protocol/signing';
import type { TelemetrySink } from '@gyblos/protocol/telemetry';
import { saveJson } from '@gyblos/runtime';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';
import { memorySnapshot } from '@gyblos/runtime/memory';
import type { bindEndpoint } from '@gyblos/transport-iroh/endpoint';

import { openCachedInput, type CachedInputRecorder } from './cached-input';
import {
  assertSellerPaymentTerms,
  type SellerPayments,
} from './chain-payments';
import {
  NODE_ERROR_CODES,
  SELLER_LISTENER_DIAGNOSTICS,
  SELLER_PUBLIC_RECORDS,
  SELLER_TRANSPORT_MODES,
} from './constants';
import { prepareSellerControl } from './control-startup';
import { createLocalDiagnostics } from './diagnostics-startup';
import {
  assertReadinessCurrent,
  type ReadinessRecord,
} from './engine-readiness';
import type { createSellerEngine } from './engine-registry';
import { NodeError, type StartupErrorCode } from './errors';
import { createSellerFreeOffers } from './free-offers';
import { assertRoleHome } from './home';
import { sellerCapacity } from './node-config-limits';
import { openEarnings, type EarningsRecorder } from './offer-earnings';
import { loadPromoRedemptions } from './promo-redemptions';
import { openSellerSequence, type SellerSequence } from './public-sequence';
import { createSellerPublisher, publishSellerRecord } from './publisher';
import {
  startRoleUploader,
  uploadObservationBuffer,
} from './receipt-uploader-startup';
import { createSellerReceiptRuntime, openReceiptStore } from './receipts';
import {
  assertRoleKeys,
  loadRole,
  rolePath,
  roleSigner,
  type RoleConfig,
} from './roles';
import { SellerOfferSet } from './seller-offer-set';
import {
  assertOffersHeadroom,
  liveSellerOffer,
  prepareSellerOffers,
  retrySellerOffers,
} from './seller-offers';
import { startSellerSessionHost } from './seller-session-directory';
import { loadSellerSettings, type SellerSettings } from './seller-settings';
import { openSellerStatus, type SellerStatusFile } from './seller-status';
import { bindSellerEndpoint, serveSellerTransport } from './seller-transport';
import { createLocalTelemetry } from './telemetry-startup';

// Refresh refusals that a later observation can clear.
const TRANSIENT = new Set<string>([
  CONTROL_CODES.STALE,
  CONTROL_CODES.EXPIRED,
  CONTROL_CODES.BUSY,
  CONTROL_CODES.CANCELLED,
]);

// Private: each offer's latest warmup outcome, rewritten whole as { offers: [...] } in index order.
function readinessDiagnostics() {
  const outcomes = new Map<number, ReadinessRecord>();
  let writing = Promise.resolve();
  return async (index: number, record: ReadinessRecord) => {
    outcomes.set(index, record);
    const snapshot = {
      offers: [...outcomes]
        .sort(([left], [right]) => left - right)
        .map(([offer, outcome]) => ({ index: offer, ...outcome })),
    };
    writing = writing
      .catch(() => {})
      .then(() =>
        saveJson(
          rolePath(P2P_ROLES.SELLER, DIAGNOSTICS.readinessFilename),
          snapshot,
        ),
      );
    await writing;
  };
}

// Private status: which config.toml offers are listed now, without engine URLs.
function offerStatus(settings: SellerSettings, offers: SellerOfferSet) {
  const listed = new Set(offers.listed().map((offer) => offer.index));
  return settings.offers.map(({ offer, engine }) => ({
    index: engine.index,
    modelId: offer.modelId,
    engine: engine.engine.kind,
    maxConcurrentRequests: offer.maxConcurrentRequests,
    listed: listed.has(engine.index),
  }));
}

export interface SellerStartOptions {
  buyerAuthKeys?: readonly BuyerAuthKey[];
  telemetry?: TelemetrySink;
  // Explicit composition port; omission keeps the normal engine registry and pinned artifacts.
  createEngine?: typeof createSellerEngine;
  engineWaiting?: (code: StartupErrorCode | undefined) => void;
  engineRetryMs?: number;
  bind?: typeof bindEndpoint;
  // Builds the payment server for paid offers from the seller's role; without it, paid offers
  // refuse startup with SELLER_PAID_EXECUTION_UNAVAILABLE.
  payments?: (
    role: RoleConfig,
    context: {
      network: SolanaNetwork;
      maxSessions: number;
      blockWindow?: number;
      diagnostics: DiagnosticSink;
    },
  ) => Promise<SellerPayments>;
}

type Disposers = (() => Promise<void>)[];

async function loadSeller(options: SellerStartOptions) {
  const config = await loadRole(P2P_ROLES.SELLER).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    throw new NodeError(NODE_ERROR_CODES.SELLER_ROLE_MISSING);
  });
  if (config.role !== P2P_ROLES.SELLER)
    throw new NodeError(NODE_ERROR_CODES.SELLER_ROLE_NOT_SELLER);
  // Settings refuse missing offers, and paid offers unless a payment server can be built.
  const settings = await loadSellerSettings(process.env, undefined, {
    paidSelling: options.payments !== undefined,
  });
  const sellsPaid = settings.offers.some(
    ({ offer }) => offer.kind === OFFER_PRICING_KINDS.PAID,
  );
  await assertRoleKeys(config, process.env, sellsPaid);
  return { config, settings, sellsPaid };
}

function openObservability(
  options: SellerStartOptions,
  settings: SellerSettings,
  disposers: Disposers,
) {
  // Seller events (latency, route, refusals, failures) also go to the metrics uploader.
  const observations = uploadObservationBuffer(
    process.env,
    settings.chain.caip2,
  );
  const telemetry = createLocalTelemetry({
    enabled: settings.telemetryFile,
    environment: process.env,
    role: P2P_ROLES.SELLER,
    sink: options.telemetry,
    observers: observations ? [observations.sink] : [],
  });
  disposers.push(telemetry.close);
  // Local operational records for `gyblos logs`: channel failures, without their error text.
  const diagnostics = createLocalDiagnostics(
    process.env,
    P2P_ROLES.SELLER,
    settings.diagnostics,
  );
  disposers.push(diagnostics.close);
  return { observations, telemetry, diagnostics };
}

async function openOfferMetrics(
  settings: SellerSettings,
  diagnostics: DiagnosticSink,
  disposers: Disposers,
) {
  const cachedInput = await openCachedInput({
    path: rolePath(P2P_ROLES.SELLER, ROLE_FILES.cachedInput),
    diagnostics,
  });
  disposers.push(cachedInput.close);
  const earnings = settings.offers.some((offer) => offer.cost)
    ? await openEarnings({
        path: rolePath(P2P_ROLES.SELLER, ROLE_FILES.earnings),
        diagnostics,
      })
    : undefined;
  if (earnings) disposers.push(earnings.close);
  return { cachedInput, earnings };
}

// The seller runs its engines; startup only warms each at its offer URL and never starts one.
async function warmOffers(
  options: SellerStartOptions,
  settings: SellerSettings,
  status: SellerStatusFile,
  metrics: { cachedInput: CachedInputRecorder; earnings?: EarningsRecorder },
) {
  const capacity = sellerCapacity(
    settings.limits,
    settings.offers.map(({ offer }) => offer),
  );
  const dependencies = {
    capacity,
    create: options.createEngine,
    fetch: globalThis.fetch,
    environment: process.env,
    snapshot: memorySnapshot,
    record: readinessDiagnostics(),
    ...metrics,
  };
  const { engineWaiting } = options;
  const { ready, pending } = await prepareSellerOffers(settings, {
    ...dependencies,
    firstRetryMs: options.engineRetryMs,
    waiting: engineWaiting
      ? async (code) => {
          await status.waiting(code);
          engineWaiting(code);
        }
      : undefined,
  });
  return { capacity, dependencies, ready, pending };
}

async function openPayments(
  payments: NonNullable<SellerStartOptions['payments']>,
  { config, settings, diagnostics, disposers }: SellerStart,
) {
  const paid = await payments(config, {
    network: settings.chain.network,
    maxSessions: settings.limits.maxSessions,
    ...(settings.limits.sessionWindow !== undefined && {
      blockWindow: settings.limits.sessionWindow,
    }),
    diagnostics: diagnostics.write,
  });
  disposers.push(paid.close);
  assertSellerPaymentTerms(paid.description, config.mint, settings.chain);
  return paid;
}

function quotedOffers(offers: SellerOfferSet, sellsSessions: boolean) {
  return {
    readiness: () => offers.readiness(),
    listed: () =>
      offers
        .listed()
        .map((offer) =>
          offer.offer.kind === OFFER_PRICING_KINDS.PAID && !sellsSessions
            ? { ...offer, tools: false }
            : offer,
        ),
  };
}

function openReceipts(start: SellerStart, signer: Signer) {
  const { settings, capacity, observations, disposers } = start;
  const { nodeId } = start.config;
  const store = openReceiptStore({
    environment: process.env,
    role: P2P_ROLES.SELLER,
    nodeId,
  });
  const receipts = createSellerReceiptRuntime({
    nodeId,
    store,
    signer,
    slots: capacity.requests,
  });
  disposers.push(receipts.close);
  // Sends this seller's receipts to the metrics collector; failures only delay, never block serving.
  const uploader = startRoleUploader({
    environment: process.env,
    store,
    nodeId,
    role: P2P_ROLES.SELLER,
    signer,
    observations,
    caip2: settings.chain.caip2,
  });
  if (uploader) disposers.push(uploader.close);
  return receipts;
}

function canPublish(offers: SellerOfferSet) {
  const observed = offers.readiness();
  return (
    !observed.busy &&
    observed.observedAt <= Date.now() &&
    observed.validUntil > Date.now()
  );
}

function publishRecords(baseUrl: string, network: Network, start: SellerStart) {
  return async (record: SignedPublicV2, signal: AbortSignal) => {
    await publishSellerRecord(
      {
        baseUrl,
        record,
        signal,
        fetch: globalThis.fetch,
        timeoutMs: SELLER_DISCOVERY.requestMs,
      },
      process.env,
      network.nodeSigner,
      {
        requests: start.capacity.requests,
        perOffer: start.capacity.perOffer,
        offers: start.settings.offers.map(({ offer }) => offer),
        welcome: network.welcome,
      },
      network.routes.httpsOrigin,
      network.routes.mode === SELLER_TRANSPORT_MODES.BOTH,
    );
  };
}

type Loaded = Awaited<ReturnType<typeof loadSeller>>;
type Observability = ReturnType<typeof openObservability>;
type Network = Awaited<ReturnType<typeof bindSellerEndpoint>>;
type Receipts = ReturnType<typeof openReceipts>;
interface SellerStart extends Loaded, Observability {
  options: SellerStartOptions;
  startedAt: number;
  disposers: Disposers;
  capacity: ReturnType<typeof sellerCapacity>;
  offers: SellerOfferSet;
  owner: Awaited<ReturnType<typeof roleSigner>>;
}

function offerObservers({ settings, telemetry }: SellerStart) {
  const engineKind = (index: number) =>
    settings.offers[index]!.engine.engine.kind;
  return {
    engineKind,
    telemetry: telemetry.sink
      ? { sink: telemetry.sink, engineKind }
      : undefined,
  };
}

async function openSessions(
  start: SellerStart,
  paid: SellerPayments,
  receipts: () => Receipts,
) {
  const { options, config, settings, capacity, offers, disposers } = start;
  const { engineKind, telemetry } = offerObservers(start);
  const sessions = await startSellerSessionHost({
    ...paid.sessions,
    requireBuyerAccess: options.buyerAuthKeys !== undefined,
    longRequests: settings.limits.longRequests,
    maxOperations: paid.sessions.blockWindow
      ? capacity.paidStreams
      : capacity.operations,
    receipts: (index) => ({
      publisher: receipts().paidPublisher,
      engineKind: engineKind(index),
    }),
    telemetry,
    diagnostics: start.diagnostics.write,
    description: paid.description,
    owner: start.owner.address,
    nodeId: config.nodeId,
    offers: () => offers.all(),
    now: Date.now,
  });
  disposers.push(sessions.close);
  return sessions;
}

async function openControl(
  start: SellerStart,
  network: Network,
  paid: SellerPayments | undefined,
  sellsSessions: boolean,
  sequence: SellerSequence,
) {
  const { options, config, settings, owner, offers, disposers } = start;
  const { relayOnly } = settings;
  const control = await prepareSellerControl({
    buyerAuthKeys: options.buyerAuthKeys,
    owner,
    sequence,
    promoLedger: await loadPromoRedemptions(process.env),
    catalogMs: settings.publication
      ? SELLER_PUBLIC_RECORDS.catalogMs
      : undefined,
    nodeId: config.nodeId,
    nodeSigner: network.nodeSigner,
    network: settings.chain.caip2,
    // Quotes name the payment server's own terms when selling paid; free quotes never use them.
    mint: paid?.description.mint ?? config.mint,
    payTo: paid?.description.payTo ?? config.payTo ?? owner.address,
    feePayer: paid?.description.feePayer ?? owner.address,
    authorizer: paid?.description.authorizer ?? owner.address,
    blockWindow: paid?.sessions.blockWindow,
    get endpoint() {
      return network.routes.info;
    },
    relayOnly,
    offers: quotedOffers(offers, sellsSessions),
  });
  disposers.push(async () => {
    await control.records.withdraw();
  });
  return control;
}
type Control = Awaited<ReturnType<typeof openControl>>;

function serveOffers(
  start: SellerStart,
  network: Network,
  control: Control,
  receipts: Receipts,
  sessions: Awaited<ReturnType<typeof openSessions>> | undefined,
) {
  const { options, config, settings, capacity, offers } = start;
  const { nodeId } = config;
  const { relayOnly, limits } = settings;
  const { engineKind, telemetry } = offerObservers(start);
  const bridge = serveSellerTransport(
    network.endpoints,
    {
      control: control.service,
      receipts: receipts.service,
      free: createSellerFreeOffers(() => offers.all(), {
        welcome: network.welcome,
        requireBuyerAccess: options.buyerAuthKeys !== undefined,
        telemetry,
        receipts: { publisher: receipts.publisher, engineKind },
        owner: start.owner.address,
        nodeId,
        now: Date.now,
        ledger: new FreeSellerLedger(
          start.startedAt,
          limits.maxFreeBuyers,
          capacity.operations,
        ),
      }),
      batchSessions: sessions?.service,
    },
    {
      relayOnly,
      limits: { ...limits, maxConcurrentRequests: capacity.paidStreams },
      onListenerEnd: network.routes.retire,
    },
  );
  network.serving.close = () => bridge.close().catch(network.cleanupFailed);
}

function watchSellerRoutes(
  network: Network,
  saveStatus: () => Promise<void>,
  disposers: Disposers,
  publication?: ReturnType<typeof createSellerPublisher>,
) {
  let writing = Promise.resolve();
  const write = () => {
    const next = writing.then(saveStatus);
    writing = next.catch(() => {});
    return next;
  };
  network.routes.changed = () => {
    void write();
    void publication?.tick();
  };
  disposers.push(async () => {
    network.routes.changed = () => {};
    await writing;
  });
  return write;
}

async function publishOffers(
  start: SellerStart,
  network: Network,
  control: Control,
  warmed: Awaited<ReturnType<typeof warmOffers>>,
  status: SellerStatusFile,
) {
  const { config, settings, offers, disposers } = start;
  // The last publication error, kept in status.json so `gyblos seller status` can show why the index
  // refused this seller. Written only when it changes.
  let publicationError: string | null = null;
  let publicationChanged = () => {};
  const publication = settings.publication
    ? createSellerPublisher({
        onError: (code) => {
          publicationError = code;
          publicationChanged();
        },
        records: control.records,
        canPublish: () => !network.routes.failure && canPublish(offers),
        publish: publishRecords(settings.publication.baseUrl, network, start),
      })
    : undefined;
  if (publication) {
    disposers.push(() => publication.stop());
    publication.start();
  }
  // A refresh refused by a concurrent change is retried at the next change or tick; it must not
  // invalidate the offer whose tick ran it. Any other failure still does.
  offers.start(async () => {
    await control.records.refresh().catch((error: unknown) => {
      if (!(error instanceof ControlError && TRANSIENT.has(error.code)))
        throw error;
    });
    void publication?.resume();
  });
  disposers.push(() => offers.stop());
  const saveStatus = () => {
    if (network.routes.failure)
      return status.failed(
        network.routes.failure,
        SELLER_LISTENER_DIAGNOSTICS.runtime,
      );
    return status.ready({
      nodeId: config.nodeId,
      relayOnly: settings.relayOnly,
      offers: offerStatus(settings, offers),
      maxConcurrentRequests: settings.limits.maxConcurrentRequests,
      ...(network.routes.offerTicket && {
        offerTicket: network.routes.offerTicket,
      }),
      ...(settings.transportMode !== SELLER_TRANSPORT_MODES.IROH && {
        transportMode: network.routes.mode,
      }),
      ...(settings.transportMode !== network.routes.mode && {
        configuredTransportMode: settings.transportMode,
      }),
      ...(publication ? { publication: { lastError: publicationError } } : {}),
    });
  };
  const writeReady = watchSellerRoutes(
    network,
    saveStatus,
    disposers,
    publication,
  );
  publicationChanged = () => {
    writeReady().catch(() => {});
  };
  const retry = retrySellerOffers(warmed.pending, {
    ...warmed.dependencies,
    add: async (live) => {
      offers.add(live);
      // The new membership is signed now rather than at the next renewal tick.
      await control.records.refresh().catch(() => {});
      await writeReady().catch(() => {});
    },
  });
  disposers.push(() => retry.stop());
  await writeReady();
  return publication;
}

async function startTransport(
  start: SellerStart,
  status: SellerStatusFile,
  sessions: Awaited<ReturnType<typeof openSessions>> | undefined,
) {
  const { settings, config, options, disposers, diagnostics } = start;
  await status.stage(
    settings.transportMode === SELLER_TRANSPORT_MODES.HTTPS
      ? 'https-endpoint'
      : 'iroh-endpoint',
  );
  const network = await bindSellerEndpoint(
    settings,
    config.nodeId,
    sessions !== undefined,
    options.bind,
    diagnostics.write,
    !!sessions?.service.blockWindow,
  );
  disposers.push(() => network.serving.close());
  return network;
}

async function runStages(
  options: SellerStartOptions,
  startedAt: number,
  disposers: Disposers,
  status: SellerStatusFile,
) {
  await status.stage('configuration');
  const loaded = await loadSeller(options);
  const { config, settings, sellsPaid } = loaded;
  const observability = openObservability(options, settings, disposers);
  const sequence = await openSellerSequence({
    environment: process.env,
    nodeId: config.nodeId,
  });
  await status.stage('private-engine-warmup');
  const metrics = await openOfferMetrics(
    settings,
    observability.diagnostics.write,
    disposers,
  );
  const warmed = await warmOffers(options, settings, status, metrics);
  const { capacity, ready } = warmed;
  await status.stage('role-signers');
  // Free execution signs only with the owner key; it also fills the quote's unused payment roles.
  const owner = await roleSigner(P2P_ROLES.SELLER, 'owner');
  await status.stage('control-readiness');
  const offers = new SellerOfferSet();
  for (const offer of ready)
    offers.add(await liveSellerOffer(offer, warmed.dependencies));
  const start: SellerStart = {
    ...loaded,
    ...observability,
    options,
    startedAt,
    disposers,
    capacity,
    offers,
    owner,
  };
  let paid: SellerPayments | undefined;
  if (sellsPaid && options.payments) {
    await status.stage('payments');
    paid = await openPayments(options.payments, start);
  }
  const sessions = paid?.sessions
    ? await openSessions(start, paid, () => receipts)
    : undefined;
  const network = await startTransport(start, status, sessions);
  await assertOffersHeadroom(ready, memorySnapshot);
  assertReadinessCurrent(offers.readiness().validUntil, Date.now());
  const receipts = openReceipts(start, network.nodeSigner);
  const control = await openControl(
    start,
    network,
    paid,
    sessions !== undefined,
    sequence,
  );
  serveOffers(start, network, control, receipts, sessions);
  const publication = await publishOffers(
    start,
    network,
    control,
    warmed,
    status,
  );
  return {
    publication: publication ? () => publication.health() : undefined,
    receipts: receipts.health,
    telemetry: observability.telemetry.health,
  };
}

export async function startSeller(options: SellerStartOptions = {}) {
  const startedAt = Date.now();
  const disposers: Disposers = [];
  const close = async () => {
    for (const dispose of disposers.splice(0).reverse())
      await dispose().catch(() => {});
  };
  // The phase startup reached, written as failed if it throws once the role home is known good.
  const status = openSellerStatus();
  try {
    // Before the first status write, which would create the new role directory.
    await assertRoleHome(P2P_ROLES.SELLER);
    await status.readPreviousFailure();
    const running = await runStages(options, startedAt, disposers, status);
    return { close, ...running };
  } catch (error) {
    await close();
    await status.failed(error);
    throw error;
  }
}
