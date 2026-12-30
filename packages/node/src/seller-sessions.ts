// Owns one explicitly permitted buyer session for the daemon, independently of Iroh connections.
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { canonicalJson } from '@gyblos/protocol';
import {
  BATCH_METHODS,
  batchError,
  batchFail,
  matchBatchTerms,
  verifyBatchQuote,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { validateOfferV2Time } from '@gyblos/protocol/offer-v2';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import type { PaymentDescription } from '@gyblos/protocol/payment';
import {
  SESSION_CODES,
  SESSION_STATES,
  type PaymentSessionTerms,
  type SessionSeller,
} from '@gyblos/protocol/payment-session';
import type {
  BatchChannelService,
  BatchExchangeTail,
} from '@gyblos/transport-iroh/batch-server';

import { isBlockSeller } from './batch-block-ports';
import { batchLiveOffer } from './batch-generation';
import { createSellerBatchSession } from './batch-seller';
import { SELLER_CHANNEL_DIAGNOSTICS } from './constants';
import {
  sellerChannelDiagnostics,
  undeliveredUnbilledReport,
  type SellerChannelOperation,
} from './seller-channel-diagnostics';
import { requireBlocksForLongRequest } from './seller-long-requests';
import type { LiveSellerOffer } from './seller-offer-set';
import type { SellerSessionBackend } from './session-backend';

export interface SellerSessionOptions {
  blockWindow?: number;
  blockTargetTokens?: number;
  admit?: () => Promise<void>;
  receipts?: import('./batch-seller').SellerBatchSessionOptions['receipts'];
  diagnostics?: import('@gyblos/runtime/diagnostics').DiagnosticSink;
  telemetry?: {
    sink: import('@gyblos/protocol/telemetry').TelemetrySink;
    engineKind: (
      index: number,
    ) => import('@gyblos/protocol/constants').EngineKind;
    now?: () => number;
  };
  buyerNodeId: string;
  backend: SellerSessionBackend;
  description: PaymentDescription;
  owner: string;
  nodeId: string;
  offers: () => readonly LiveSellerOffer[];
  now: () => number;
}
export interface SellerSessionHost {
  ownsSession?: () => boolean;
  channelOpen?: () => boolean;
  chargedAtomic?: () => string | undefined;
  closeQuiet?: (starting: () => boolean) => Promise<void>;
  service: BatchChannelService;
  close(): Promise<void>;
}
interface Binding {
  terms: PaymentSessionTerms;
  session: SessionSeller;
  service: BatchChannelService;
}
function ownTerms(
  input: PaymentSessionTerms,
  options: SellerSessionOptions,
  fresh: boolean,
) {
  const own = options.description;
  const terms = matchBatchTerms(input, {
    ...input,
    owner: options.owner,
    sellerNodeId: options.nodeId,
    buyerNodeId: options.buyerNodeId,
    network: own.network,
    mint: own.mint,
    payTo: own.payTo,
    feePayer: own.feePayer,
    authorizer: own.authorizer,
    treasury: own.treasury,
    protocolFeeBps: own.protocolFeeBps,
  });
  if (
    BigInt(terms.depositAtomic) >
      BigInt(BATCH_SESSION_DEFAULTS.maxDepositAtomic) ||
    terms.withdrawDelaySeconds < BATCH_SESSION_DEFAULTS.withdrawDelaySeconds ||
    terms.withdrawDelaySeconds >
      BATCH_SESSION_DEFAULTS.maxWithdrawDelaySeconds ||
    (fresh &&
      (BigInt(terms.depositAtomic) <
        BigInt(BATCH_SESSION_DEFAULTS.minDepositAtomic) ||
        terms.expiresAt <= options.now() ||
        terms.expiresAt > options.now() + BATCH_SESSION_DEFAULTS.maxLifetimeMs))
  )
    return batchFail(SESSION_CODES.LIMIT);
  return terms;
}
function binding(
  options: SellerSessionOptions,
  terms: PaymentSessionTerms,
  session: SessionSeller,
): Binding {
  return {
    terms,
    session,
    service: createSellerBatchSession({
      session,
      terms,
      telemetry: options.telemetry,
      blockTargetTokens: options.blockTargetTokens,
      receipts: options.receipts,
      now: options.now,
      offers: options.offers,
      onUndeliveredUnbilled: undeliveredUnbilledReport(options.diagnostics),
    }),
  };
}
// Empty transport identity is only a candidate; backend.renew verifies exact unsigned durable state. A
// session preparing without a channel is bound again through the backend before an OPEN with its terms,
// so the registry checks capacity and indexes the buyer first (a released never-funded one left the
// index); new terms still renew.
async function refuseBusyOrRebind(
  state: { current?: Binding },
  replacing: boolean,
  opening: boolean,
) {
  const before = state.current?.session.snapshot().state;
  if (
    replacing &&
    (before === SESSION_STATES.OPEN || before === SESSION_STATES.CLOSING)
  )
    await state.current!.session.observeSettlement?.();
  const snapshot = state.current?.session.snapshot();
  const preparing =
    snapshot?.state === SESSION_STATES.OPENING && snapshot.channelId === '';
  if (replacing && snapshot?.state !== SESSION_STATES.CLOSED && !preparing)
    return batchFail(SESSION_CODES.BUSY);
  if (!preparing || replacing || !opening) return;
  await state.current!.session.dispose();
  state.current = undefined;
}
function requireOffer(
  options: SellerSessionOptions,
  request: BatchChannelRequest,
  offer: Awaited<ReturnType<typeof verifyBatchQuote>>,
  blockMode: boolean,
) {
  const opening = request.method === BATCH_METHODS.OPEN;
  const live = batchLiveOffer(offer, options.offers(), options.now(), opening);
  if (blockMode && !live.meter.stablePrefix)
    return batchFail(SESSION_CODES.UNAVAILABLE);
  requireBlocksForLongRequest(request, live, blockMode);
}
async function operation(
  options: SellerSessionOptions,
  state: { current?: Binding },
  request: BatchChannelRequest,
  peer: string,
  signal: AbortSignal,
  ...tail: BatchExchangeTail
) {
  const [, , blockMode] = tail;
  signal.throwIfAborted();
  if (!state.current) {
    const stored = await options.backend.inspect();
    if (stored)
      state.current = binding(
        options,
        ownTerms(stored.terms, options, false),
        await options.backend.create(stored.terms),
      );
  }
  if (
    request.method === BATCH_METHODS.PREPARE ||
    request.method === BATCH_METHODS.OPEN
  ) {
    const proposed = request.params.terms ?? state.current?.terms;
    if (!proposed) return batchFail();
    const replacing =
      state.current !== undefined &&
      canonicalJson(state.current.terms) !== canonicalJson(proposed);
    const terms = ownTerms(proposed, options, !state.current || replacing);
    const offer = await verifyBatchQuote(
      request.params.quote,
      terms,
      peer,
      options.now(),
      replacing ? undefined : state.current?.session.depositAtomic?.(),
    );
    signal.throwIfAborted();
    const opening = request.method === BATCH_METHODS.OPEN;
    requireOffer(options, request, offer, Boolean(blockMode));
    if (
      offer.blockWindow &&
      (!blockMode || offer.blockWindow > (options.blockWindow ?? 1))
    )
      return batchFail(SESSION_CODES.BINDING);
    if (
      state.current &&
      isBlockSeller(state.current.session) &&
      state.current.session.blockWindow !== offer.blockWindow
    )
      return batchFail(SESSION_CODES.BINDING);
    await refuseBusyOrRebind(state, replacing, opening);
    const check = () => {
      signal.throwIfAborted();
      const now = options.now();
      if (!opening) validateOfferV2Time(offer, now);
      if (now >= terms.expiresAt) return batchFail(SESSION_CODES.LIMIT);
    };
    check();
    if (request.method === BATCH_METHODS.PREPARE || !state.current || replacing)
      await options.admit?.();
    if (request.method === BATCH_METHODS.PREPARE) return { terms };
    if (replacing && state.current) {
      if (!options.backend.renew) return batchFail(SESSION_CODES.CLOSED);
      const expected = state.current.session.snapshot().channelId;
      await state.current.session.dispose();
      state.current = undefined;
      check();
      await options.backend.renew(expected, terms, request.params.payload);
    }
    if (!state.current) {
      const session = await options.backend.create(
        terms,
        request.params.payload,
        offer.blockWindow,
      );
      if (signal.aborted) {
        await session.dispose();
        signal.throwIfAborted();
      }
      state.current = binding(options, terms, session);
    }
  }
  if (!state.current) return batchFail(SESSION_CODES.UNAVAILABLE);
  const { session, service } = state.current;
  if (request.method !== BATCH_METHODS.OPEN)
    return service.exchange(request, peer, signal, ...tail);
  if (blockMode && !isBlockSeller(session))
    return batchFail(SESSION_CODES.UNAVAILABLE);
  return { snapshot: await session.open(request.params.payload) };
}
function topUpService(
  options: SellerSessionOptions,
  state: { current?: Binding },
  report: ReturnType<typeof sellerChannelDiagnostics>,
): BatchChannelService['topUp'] {
  return async (request, peer) => {
    if (peer !== options.buyerNodeId)
      return batchFail(PAID_EXECUTION_CODES.PEER);
    return report(SELLER_CHANNEL_DIAGNOSTICS.topUp, async () => {
      const session = state.current?.session;
      if (!session?.topUp) return batchFail(SESSION_CODES.UNAVAILABLE);
      return session.topUp(request, peer);
    });
  };
}
function quietClose(state: { current?: Binding }, unused: () => boolean) {
  return async (starting: () => boolean) =>
    state.current?.session.closeQuiet?.(() => unused() && starting());
}
export async function startSellerSessions(
  options: SellerSessionOptions,
): Promise<SellerSessionHost> {
  const state: { current?: Binding } = {};
  const stored = await options.backend.inspect();
  if (stored) {
    const terms = ownTerms(stored.terms, options, false);
    const session = await options.backend.create(terms);
    state.current = binding(options, terms, session);
  }
  const { report, run, drain, unused } = sessionOperations(options);
  const snapshot = () => {
    try {
      return state.current?.session.snapshot();
    } catch {
      return undefined;
    }
  };
  return {
    chargedAtomic: () => snapshot()?.cumulativeAtomic,
    closeQuiet: quietClose(state, unused),
    channelOpen: () => snapshot()?.state === SESSION_STATES.OPEN,
    ownsSession: () => {
      if (!state.current) return false;
      try {
        const { state: stored, channelId } = state.current.session.snapshot();
        return stored === SESSION_STATES.OPENING
          ? channelId !== ''
          : stored !== SESSION_STATES.CLOSED;
      } catch {
        // An unreadable journal must retain its owner and its recovery timer.
        return true;
      }
    },
    service: {
      sessionWindow(peer, channelId) {
        if (
          peer !== options.buyerNodeId ||
          !channelId ||
          snapshot()?.channelId !== channelId
        )
          return undefined;
        return !!state.current?.service.blockWindow;
      },
      fundedWindow: (peer) => state.current?.service.fundedWindow?.(peer),
      awaitsApproval: (approval, peer) =>
        state.current?.service.awaitsApproval?.(approval, peer),
      exchange: (request, peer, signal, ...tail) =>
        run(
          peer,
          signal,
          request.method,
          () => operation(options, state, request, peer, signal, ...tail),
          shareable(request, state.current, tail),
        ),
      resumeBlock: (approval, peer, signal) =>
        run(peer, signal, SELLER_CHANNEL_DIAGNOSTICS.resumeBlock, () => {
          if (!state.current?.service.resumeBlock)
            return batchFail(SESSION_CODES.UNAVAILABLE);
          return state.current.service.resumeBlock(approval, peer, signal);
        }),
      topUp: topUpService(options, state, report),
    },
    async close() {
      await drain();
      await state.current?.session.dispose();
    },
  };
}

function shareable(
  request: BatchChannelRequest,
  current: Binding | undefined,
  tail: BatchExchangeTail,
) {
  if (
    !current ||
    (!tail[2] && request.method !== BATCH_METHODS.SNAPSHOT) ||
    current.session.snapshot().state !== SESSION_STATES.OPEN ||
    !isBlockSeller(current.session) ||
    !current.session.blockWindow
  )
    return false;
  if (request.method === BATCH_METHODS.SNAPSHOT) return true;
  if (request.method === BATCH_METHODS.EXECUTE) return !!tail[1];
  if (
    request.method !== BATCH_METHODS.OPEN &&
    request.method !== BATCH_METHODS.PREPARE
  )
    return false;
  return (
    canonicalJson(request.params.terms ?? current.terms) ===
    canonicalJson(current.terms)
  );
}

function sessionOperations(options: SellerSessionOptions) {
  const active = new Set<Promise<unknown>>();
  let managing = false;
  let closed = false;
  const report = sellerChannelDiagnostics(options.diagnostics);
  const run = async <T>(
    peer: string,
    signal: AbortSignal,
    method: SellerChannelOperation,
    operation: () => Promise<T>,
    shared = false,
  ) => {
    if (closed) return batchFail(SESSION_CODES.UNAVAILABLE);
    if (peer !== options.buyerNodeId)
      return batchFail(PAID_EXECUTION_CODES.PEER);
    if (managing || active.size >= (shared ? (options.blockWindow ?? 1) : 1))
      return batchFail(SESSION_CODES.BUSY);
    signal.throwIfAborted();
    const running = report(method, operation);
    managing = !shared;
    active.add(running);
    try {
      return await running;
    } catch (error) {
      if (signal.aborted) return batchFail(PAID_EXECUTION_CODES.CANCELLED);
      throw batchError(error);
    } finally {
      managing = false;
      active.delete(running);
    }
  };
  return {
    report,
    run,
    unused: () => !closed && active.size === 0,
    async drain() {
      closed = true;
      await Promise.allSettled(active);
    },
  };
}
