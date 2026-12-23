// Starts the P2P seller: warms its engines, signs public records and serves the Iroh bridge, warming late
// offers in the background. Paid offers need a caller-supplied payment server, else they refuse
// startup. Tears everything down in reverse order on failure.
import { EndpointTicket } from '@number0/iroh';

import {
  DIAGNOSTICS,
  ROLE_FILES,
  SELLER_DISCOVERY,
  TRANSPORT_TIMEOUTS,
} from '@gyblos/config';
import type { SolanaNetwork } from '@gyblos/config/network';
import { FreeSellerLedger } from '@gyblos/core/free-admission';
import type { BuyerAuthKey } from '@gyblos/protocol/buyer-auth';
import {
  CONTROL_CODES,
  OFFER_PRICING_KINDS,
  P2P_ROLES,
} from '@gyblos/protocol/constants';
import { ControlError } from '@gyblos/protocol/control-validation';
import type { TelemetrySink } from '@gyblos/protocol/telemetry';
import { saveJson } from '@gyblos/runtime';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';
import { memorySnapshot } from '@gyblos/runtime/memory';
import { withDeadline } from '@gyblos/transport-iroh/deadline';
import { bindEndpoint } from '@gyblos/transport-iroh/endpoint';

import {
  assertSellerPaymentTerms,
  type SellerPayments,
} from './chain-payments';
import {
  NODE_ERROR_CODES,
  SELLER_DAEMON_STATES,
  SELLER_PUBLIC_RECORDS,
} from './constants';
import { prepareSellerControl } from './control-startup';
import { createLocalDiagnostics } from './diagnostics-startup';
import {
  assertReadinessCurrent,
  type ReadinessRecord,
} from './engine-readiness';
import type { createSellerEngine } from './engine-registry';
import { NodeError, startupErrorCode, type StartupErrorCode } from './errors';
import { createSellerFreeOffers } from './free-offers';
import { assertRoleHome } from './home';
import { sellerCapacity } from './node-config-limits';
import { loadPromoRedemptions } from './promo-redemptions';
import { openSellerSequence } from './public-sequence';
import { createSellerPublisher, publishSellerRecord } from './publisher';
import {
  startRoleUploader,
  uploadObservationBuffer,
} from './receipt-uploader-startup';
import { createSellerReceiptRuntime, openReceiptStore } from './receipts';
import {
  assertRoleKeys,
  loadRole,
  nodeSecret,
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
import { previousFailure } from './seller-status';
import { serveSellerTransport } from './seller-transport';
import { createLocalTelemetry } from './telemetry-startup';
import { configuredWelcome } from './welcome-seller';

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
    listed: listed.has(engine.index),
  }));
}

export async function startSeller(
  options: {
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
        diagnostics: DiagnosticSink;
      },
    ) => Promise<SellerPayments>;
  } = {},
) {
  const startedAt = Date.now();
  const disposers: (() => Promise<void>)[] = [];
  const close = async () => {
    for (const dispose of disposers.splice(0).reverse())
      await dispose().catch(() => {});
  };
  const statusPath = rolePath(P2P_ROLES.SELLER, ROLE_FILES.status);
  // The phase startup reached, written as failed if it throws once the role home is known good.
  let phase: string | undefined;
  try {
    // Before the first status write, which would create the new role directory.
    await assertRoleHome(P2P_ROLES.SELLER);
    const lastFailure = await previousFailure(statusPath);
    const stage = (next: string) => {
      phase = next;
      return saveJson(statusPath, {
        status: SELLER_DAEMON_STATES.STARTING,
        phase,
        lastFailure,
        runId: process.env.GYBLOS_P2P_RUN_ID,
      });
    };
    await stage('configuration');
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
    const publicationConfig = settings.publication;
    const publicSequence = await openSellerSequence({
      environment: process.env,
      nodeId: config.nodeId,
    });
    await stage('private-engine-warmup');
    // The seller runs its engines; startup only warms each at its offer URL and never starts one.
    const capacity = sellerCapacity(settings.limits);
    const offerDependencies = {
      capacity,
      create: options.createEngine,
      fetch: globalThis.fetch,
      environment: process.env,
      snapshot: memorySnapshot,
      record: readinessDiagnostics(),
    };
    const { engineWaiting } = options;
    const { ready, pending } = await prepareSellerOffers(settings, {
      ...offerDependencies,
      firstRetryMs: options.engineRetryMs,
      waiting: engineWaiting
        ? async (code) => {
            await saveJson(statusPath, {
              status: SELLER_DAEMON_STATES.WAITING,
              phase,
              code,
              runId: process.env.GYBLOS_P2P_RUN_ID,
            });
            engineWaiting(code);
          }
        : undefined,
    });
    await stage('role-signers');
    // Free execution signs only with the owner key; it also fills the quote's unused payment roles.
    const owner = await roleSigner(P2P_ROLES.SELLER, 'owner');
    await stage('control-readiness');
    const offers = new SellerOfferSet(Date.now, capacity.slots !== undefined);
    for (const warmed of ready)
      offers.add(await liveSellerOffer(warmed, offerDependencies));
    const { payments } = options;
    let paid: SellerPayments | undefined;
    if (sellsPaid && payments) {
      await stage('payments');
      paid = await payments(config, {
        network: settings.chain.network,
        maxSessions: settings.limits.maxSessions,
        diagnostics: diagnostics.write,
      });
      disposers.push(paid.close);
      assertSellerPaymentTerms(paid.description, config.mint, settings.chain);
    }
    const sessions = paid?.sessions
      ? await startSellerSessionHost({
          ...paid.sessions,
          requireBuyerAccess: options.buyerAuthKeys !== undefined,
          longRequests: settings.limits.longRequests,
          maxOperations: capacity.operations,
          receipts: (index) => ({
            publisher: receipts.paidPublisher,
            engineKind: settings.offers[index]!.engine.engine.kind,
          }),
          telemetry: telemetry.sink
            ? {
                sink: telemetry.sink,
                engineKind: (index) =>
                  settings.offers[index]!.engine.engine.kind,
              }
            : undefined,
          diagnostics: diagnostics.write,
          description: paid.description,
          owner: owner.address,
          nodeId: config.nodeId,
          offers: () => offers.all(),
          now: Date.now,
        })
      : undefined;
    if (sessions) disposers.push(sessions.close);
    const quotedOffers = {
      readiness: () => offers.readiness(),
      listed: () =>
        offers
          .listed()
          .map((offer) =>
            offer.offer.kind === OFFER_PRICING_KINDS.PAID && !sessions
              ? { ...offer, tools: false }
              : offer,
          ),
    };

    await stage('iroh-endpoint');
    const { relayOnly } = settings;
    const endpoint = await (options.bind ?? bindEndpoint)(
      await nodeSecret(P2P_ROLES.SELLER),
      {
        relayOnly,
        control: true,
        freeExecution: true,
        batchSessions: sessions !== undefined,
        batchBlocks: sessions !== undefined,
        receipts: true,
        http: false,
        bindAddress: settings.irohBind,
        externalAddress: settings.irohExternalAddress,
        relayEnvironment: settings.relayEnvironment,
      },
    );
    const endpointDisposeIndex = disposers.length;
    disposers.push(() => endpoint.close());
    if (endpoint.id().toString() !== config.nodeId)
      throw new Error('Node key changed unexpectedly.');
    try {
      await withDeadline(
        endpoint.online(),
        TRANSPORT_TIMEOUTS.connectMs,
        () => {
          void endpoint.close();
        },
      );
    } catch (cause) {
      // Any failure to come online, the 30 s deadline above all; the cause stays off the one-line output.
      throw new NodeError(NODE_ERROR_CODES.SELLER_RELAY_OFFLINE, { cause });
    }
    const endpointAddress = endpoint.addr();
    await assertOffersHeadroom(ready, memorySnapshot);
    assertReadinessCurrent(offers.readiness().validUntil, Date.now());
    const endpointInfo = {
      relayUrl: endpointAddress.relayUrl(),
      directAddresses: relayOnly ? [] : endpointAddress.directAddresses(),
    };
    const nodeSigner = async (bytes: Uint8Array<ArrayBuffer>) =>
      Uint8Array.from(
        endpoint
          .secretKey()
          .sign([...bytes])
          .toBytes(),
      );
    const receiptStore = openReceiptStore({
      environment: process.env,
      role: P2P_ROLES.SELLER,
      nodeId: config.nodeId,
    });
    const receipts = createSellerReceiptRuntime({
      nodeId: config.nodeId,
      store: receiptStore,
      signer: nodeSigner,
      slots: capacity.perOffer,
    });
    disposers.push(receipts.close);
    // Sends this seller's receipts to the metrics collector; failures only delay, never block serving.
    const uploader = startRoleUploader({
      environment: process.env,
      store: receiptStore,
      nodeId: config.nodeId,
      role: P2P_ROLES.SELLER,
      signer: nodeSigner,
      observations,
      caip2: settings.chain.caip2,
    });
    if (uploader) disposers.push(uploader.close);
    const control = await prepareSellerControl({
      buyerAuthKeys: options.buyerAuthKeys,
      owner,
      sequence: publicSequence,
      promoLedger: await loadPromoRedemptions(process.env),
      catalogMs: publicationConfig
        ? SELLER_PUBLIC_RECORDS.catalogMs
        : undefined,
      nodeId: config.nodeId,
      nodeSigner,
      network: settings.chain.caip2,
      // Quotes name the payment server's own terms when selling paid; free quotes never use them.
      mint: paid?.description.mint ?? config.mint,
      payTo: paid?.description.payTo ?? config.payTo ?? owner.address,
      feePayer: paid?.description.feePayer ?? owner.address,
      authorizer: paid?.description.authorizer ?? owner.address,
      endpoint: endpointInfo,
      relayOnly,
      offers: quotedOffers,
    });
    disposers.push(async () => {
      await control.records.withdraw();
    });
    const bridge = serveSellerTransport(
      endpoint,
      {
        control: control.service,
        receipts: receipts.service,
        free: createSellerFreeOffers(() => offers.all(), {
          welcome: configuredWelcome(
            settings.chain.caip2,
            config.nodeId,
            nodeSigner,
            diagnostics.write,
          ),
          requireBuyerAccess: options.buyerAuthKeys !== undefined,
          telemetry: telemetry.sink
            ? {
                sink: telemetry.sink,
                engineKind: (index) =>
                  settings.offers[index]!.engine.engine.kind,
              }
            : undefined,
          receipts: {
            publisher: receipts.publisher,
            engineKind: (index) => settings.offers[index]!.engine.engine.kind,
          },
          owner: owner.address,
          nodeId: config.nodeId,
          now: Date.now,
          ledger: new FreeSellerLedger(
            startedAt,
            settings.limits.maxFreeBuyers,
            capacity.operations,
          ),
        }),
        batchSessions: sessions?.service,
      },
      { relayOnly, limits: settings.limits },
    );
    disposers[endpointDisposeIndex] = () => bridge.close();
    // The last publication error, kept in status.json so `gyblos seller status` can show why the index
    // refused this seller. Written only when it changes.
    let publicationError: string | null = null;
    let publicationChanged = () => {};
    const publication = publicationConfig
      ? createSellerPublisher({
          onError: (code) => {
            publicationError = code;
            publicationChanged();
          },
          records: control.records,
          canPublish: () => {
            const observed = offers.readiness();
            return (
              !observed.busy &&
              observed.observedAt <= Date.now() &&
              observed.validUntil > Date.now()
            );
          },
          publish: async (record, signal) => {
            await publishSellerRecord(
              {
                baseUrl: publicationConfig.baseUrl,
                record,
                signal,
                fetch: globalThis.fetch,
                timeoutMs: SELLER_DISCOVERY.requestMs,
              },
              process.env,
              nodeSigner,
            );
          },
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
    const offerTicket = EndpointTicket.fromAddr(endpointAddress).toString();
    const writeReady = () =>
      saveJson(statusPath, {
        status: SELLER_DAEMON_STATES.READY,
        runId: process.env.GYBLOS_P2P_RUN_ID,
        role: P2P_ROLES.SELLER,
        nodeId: config.nodeId,
        relayOnly,
        offers: offerStatus(settings, offers),
        maxConcurrentRequests: settings.limits.maxConcurrentRequests,
        offerTicket,
        ...(publication
          ? { publication: { lastError: publicationError } }
          : {}),
      });
    publicationChanged = () => {
      writeReady().catch(() => {});
    };
    const retry = retrySellerOffers(pending, {
      ...offerDependencies,
      add: async (live) => {
        offers.add(live);
        // The new membership is signed now rather than at the next renewal tick.
        await control.records.refresh().catch(() => {});
        await writeReady().catch(() => {});
      },
    });
    disposers.push(() => retry.stop());
    await writeReady();
    return {
      close,
      publication: publication ? () => publication.health() : undefined,
      receipts: receipts.health,
      telemetry: telemetry.health,
    };
  } catch (error) {
    await close();
    if (phase !== undefined)
      await saveJson(statusPath, {
        status: SELLER_DAEMON_STATES.FAILED,
        phase,
        code: startupErrorCode(error),
        runId: process.env.GYBLOS_P2P_RUN_ID,
      }).catch(() => {});
    throw error;
  }
}
