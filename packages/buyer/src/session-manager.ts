import type { AsyncLocalStorage } from 'node:async_hooks';

import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import type { BuyerApiKeyOperation } from '@gyblos/node/buyer-api-keys';
import {
  recordChannelModel,
  withChannelUsage,
} from '@gyblos/node/buyer-channel-usage';
import type { BuyerSessionOptions } from '@gyblos/node/buyer-session';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { poolDepositLimit } from '@gyblos/node/session-policy';
import {
  batchSessionTerminal,
  inspectBatchPool,
  retiredLegacyTotal,
  type UnsentOpeningFlights,
} from '@gyblos/payments-upto/batch-session';
import { canonicalJson } from '@gyblos/protocol';
import { batchFail } from '@gyblos/protocol/batch-channel';
import { BUYER_KEY_CODES, buyerKeyFail } from '@gyblos/protocol/buyer-api-keys';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import { pinnedTokenizer } from '@gyblos/protocol/models';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

import { reserveApiKey } from './api-key-execution';
import type { KeyReviewState } from './api-key-follow-up';
import type { BrokenJsonSellers } from './broken-json-sellers';
import { channelChecksAt } from './channel-checks';
import {
  poolChannelSeller,
  replacementConfirmedFor,
  sellerReplacementAuthorized,
} from './channel-eligibility';
import type { InspectBuyerChannel } from './channel-eligibility-http';
import {
  poolOpeningProbe,
  reconciledEligibility,
  reviewedWithin,
  type ChannelReview,
} from './channel-reconcile-eligibility';
import {
  credentialGateFor,
  openingReconcilerFor,
  type CheckHeld,
  type ReleaseHeld,
  type ReleaseOpening,
} from './channel-reconcile-observer';
import { desktopPermissions, selectionConfirmed } from './desktop-permissions';
import {
  admitsWinner,
  relayAllowed,
  selectWinner,
  sellerAddress,
} from './free-selection';
import type { BuyerExecutionFactory } from './free-startup';
import { verifyBuyerIdentity } from './identity';
import { dispatchWrite } from './model-routes';
import { selectionPorts, waitingPorts, type TurnPorts } from './paid-stop';
import { pinnedFallback } from './pinned-policy';
import { pinnedConfirmation, retiredConfirmation } from './pinned-selection';
import { channelRefusal, requotedChannel } from './requoted-channel';
import { restoredSellerAddress } from './seller-address';
import { keyCharges } from './session-key-proof';
import { prepareChosenMeter, sessionMeter } from './session-meters';
import {
  createSessionPreflight,
  pickMaximumAtomic,
  questionBoundFor,
  savedChannelWidth,
  sessionChains,
  type BuyerStartupOptions,
} from './session-requirements';
import * as retiring from './session-retirement';

type Context = Parameters<BuyerExecutionFactory>[0];
export type BuyerSession = BuyerSessionOptions<
  ReturnType<typeof sellerAddress>
>;
type Transport = NonNullable<BuyerSession['transport']>;
export type SelectionEntry = Awaited<ReturnType<typeof selectWinner>> & {
  permission?: BuyerApiKeyOperation;
  replacementConfirmed?: boolean;
  progress?: () => void;
} & TurnPorts;

export interface SessionState extends retiring.RetirementState, KeyReviewState {
  activeRequest?: (id: string, seller: string) => boolean;
  opensSeller?: (seller: string) => boolean;
  releaseOpening?: ReleaseOpening;
  releaseHeldOpening?: ReleaseHeld;
  checkHeldOpening?: CheckHeld;
  closedReview?: ChannelReview;
  unsentOpenings?: UnsentOpeningFlights;
  openingIntent?: AsyncLocalStorage<string | undefined>;
  selections: Map<string, SelectionEntry>;
  sending: Map<string, () => void>;
  resting?: Set<() => void>;
  brokenJson?: BrokenJsonSellers;
}
export function trustedQuote(
  context: Context,
  state: SessionState,
): BuyerSession['verify'] {
  const { prepared } = context;
  return async (quote, signal) => {
    const selected = state.selections.get(quote.offer.requestId);
    const seller =
      selected?.seller ??
      prepared.config.sellers.find(
        (candidate) => candidate.nodeId === quote.offer.nodeId,
      );
    if (
      !selected ||
      canonicalJson(selected.quote) !== canonicalJson(quote) ||
      !seller ||
      !(await verifyBuyerIdentity(prepared.identity, seller, signal))
    )
      return sessionFail(SESSION_CODES.UNVERIFIED);
    if (!(await admitsWinner(prepared, selected, Date.now())))
      return batchFail(PAID_EXECUTION_CODES.EXPIRED);
    signal.throwIfAborted();
  };
}
function sessionReceipts(
  context: Context,
  state: SessionState,
): BuyerSession['receipt'] {
  return (evidence, quote) => {
    const selected = state.selections.get(quote.offer.requestId);
    if (selected)
      return context.dependencies.receipt?.(
        selected,
        evidence,
        new AbortController().signal,
      );
  };
}
function sessionDestination(
  context: Context,
  state: SessionState,
): BuyerSession['destination'] {
  const { prepared, relayOnly } = context;
  return (terms) => {
    const seller = prepared.config.sellers.find(
      (candidate) =>
        candidate.nodeId === terms.sellerNodeId &&
        candidate.owner === terms.owner,
    );
    const selected = [...state.selections.values()].find(
      (winner) =>
        winner.seller?.nodeId === terms.sellerNodeId &&
        winner.seller.owner === terms.owner,
    )?.seller;
    const known = seller ?? selected;
    return known
      ? sellerAddress(known, relayOnly)
      : restoredSellerAddress(terms.sellerNodeId, terms.owner, relayOnly);
  };
}
function inspectPool() {
  return inspectBatchPool(batchPoolPathsIn(process.env));
}
async function previousSeller(now: () => number) {
  const usable = (await inspectPool()).flatMap((row) => {
    const stored = row.stored;
    if (!stored || now() >= row.terms.expiresAt) return [];
    return batchSessionTerminal(stored)
      ? []
      : [{ nodeId: row.terms.sellerNodeId, at: row.terms.expiresAt }];
  });
  return usable.sort((first, second) => second.at - first.at)[0]?.nodeId;
}
function pickerChannel(
  context: Context,
  options: BuyerStartupOptions,
  state: SessionState,
  manager: ReturnType<typeof createBuyerSessionPool>,
): InspectBuyerChannel {
  const config = context.prepared.config;
  const observe = retiring.observe(state, options, context.role.rpcUrl);
  return async (choice, signal, picker) => {
    if (context.role.role !== P2P_ROLES.BUYER)
      return sessionFail(SESSION_CODES.BINDING);
    const known = config.sellers.find(
      (seller) => seller.nodeId === choice.nodeId,
    );
    if (
      (known && known.owner !== choice.owner) ||
      (!known && !config.discovery?.open)
    )
      return Promise.resolve({
        blocker: SESSION_CODES.BINDING,
        channelRemainingAtomic: null,
      });
    return reconciledEligibility(
      process.env,
      {
        ...choice,
        picker,
        payer: context.role.buyer,
        network: config.request.network,
        mint: config.request.asset,
        maxAtomic: pickMaximumAtomic(config.request, choice),
        renewalPolicy: config.session,
        pinnedNodeId: config.pinnedNodeId,
        activeRequest: state.activeRequest,
        opensSeller: state.opensSeller,
      },
      options.channelClock ?? Date.now,
      observe,
      signal,
      manager,
      credentialGateFor(state),
    );
  };
}
function checkSelectedChannel(
  context: Context,
  options: BuyerStartupOptions,
  state: SessionState,
  reconcile: ReturnType<typeof openingReconcilerFor>,
) {
  const { config } = context.prepared;
  const pinnedNodeId = pinnedFallback(config) ? undefined : config.pinnedNodeId;
  const observe = retiring.observe(state, options, context.role.rpcUrl);
  return async (
    quote: SignedOfferV2,
    signal: AbortSignal,
    intent = state.openingIntent?.getStore(),
    delegated = !!state.selections.get(quote.offer.requestId)?.permission,
    confirmed = selectionConfirmed(state, quote.offer.requestId),
    requoted = false,
  ) => {
    const replacementConfirmed = await replacementConfirmedFor(
      confirmed,
      delegated,
      intent,
      quote.offer.nodeId,
      () => poolChannelSeller(process.env, quote.offer.nodeId),
    );
    const replacementAuthorized = await sellerReplacementAuthorized(
      config.discovery?.paidAuto === true ||
        config.session?.automaticChannels !== false,
      delegated,
      intent,
    );
    const result = await reviewedWithin(signal, (review) =>
      reconciledEligibility(
        process.env,
        {
          ...quote.offer,
          payer: quote.offer.buyer,
          pinnedNodeId,
          renewalPolicy: config.session,
          replacementAuthorized,
          replacementConfirmed,
          activeRequest: state.activeRequest,
          opensSeller: state.opensSeller,
        },
        options.channelClock ?? Date.now,
        observe,
        review,
        reconcile,
        credentialGateFor(state),
        state.closedReview,
      ),
    );
    const eligible = requoted ? requotedChannel(result) : result;
    if (eligible.blocker === BUYER_KEY_CODES.REVIEW)
      return buyerKeyFail(eligible.blocker);
    if (eligible.blocker)
      throw channelRefusal(eligible.blocker, quote.offer.nodeId);
    return replacementConfirmed;
  };
}
function sessionAuthorization(
  state: SessionState,
): BuyerSession['authorizeRequest'] {
  return async (quote, signal) => {
    const permission = state.selections.get(quote.offer.requestId)?.permission;
    await reserveApiKey(permission, quote, signal);
    return permission?.releaseUnsent;
  };
}
function sessionTransport(state: SessionState, relayOnly: boolean): Transport {
  return {
    relayOnly,
    relayAllowed,
    onProgress: (request) =>
      state.selections.get(request.quote.offer.requestId)?.progress?.(),
    beforeExecute: (request) =>
      state.sending.get(request.quote.offer.requestId)?.(),
    beforeDispatch: (request) => dispatchWrite(state.selections, request),
  };
}
export { desktopPermissions, selectionConfirmed, sessionTransport };
function openingChecks(context: Context, state: SessionState) {
  return openingReconcilerFor(state, {
    rpcUrl: context.role.rpcUrl,
    diagnostics: context.diagnostics,
    retired: () => retiring.retiredSellers(state),
  });
}
function sessionPreparation(
  { prepared, endpoint }: Context,
  loadMeter: ReturnType<typeof sessionMeter>,
  policy: BuyerSession['policy'],
  { pool, payer }: BuyerStartupOptions,
) {
  const modelId = () => prepared.config.request.selection.modelId;
  const width = pool ? undefined : savedChannelWidth(inspectPool);
  const peer = () => endpoint.id().toString();
  return {
    channelWidth: width,
    preflight: createSessionPreflight(loadMeter, policy, peer, payer, width),
    preparePaidChat: (model?: string) => {
      const selected = model ?? modelId();
      return pinnedTokenizer(selected)
        ? loadMeter(selected).then(() => undefined)
        : Promise.resolve();
    },
    prepareChoice: (signal: AbortSignal, model?: string) =>
      prepareChosenMeter(loadMeter, signal, model ?? modelId()),
  };
}
export function makeManager(
  context: Context,
  options: BuyerStartupOptions,
  policy: NonNullable<Context['prepared']['config']['session']>,
  state: SessionState,
) {
  const { prepared, role, endpoint, relayOnly } = context;
  const reconcile = openingChecks(context, state);
  const checkChannel = checkSelectedChannel(context, options, state, reconcile);
  const checks = channelChecksAt(context.role.rpcUrl, options.rpcFetch);
  const chains = sessionChains(options, context.diagnostics, state);
  const loadMeter = sessionMeter(
    prepared.config.request.maxAtomic,
    options,
    () => prepared.config.request.selection.modelId,
  );
  const common: BuyerSession = {
    policy,
    diagnostics: context.diagnostics,
    ...selectionPorts(state),
    onOpeningProgress: options.onOpeningProgress,
    ...desktopPermissions(state, prepared.config.discovery?.paidAuto === true),
    openingSupportsBlocks: options.pool === undefined ? true : undefined,
    endpoint,
    now: Date.now,
    inspect: async () => undefined,
    backend: async () => sessionFail(SESSION_CODES.UNAVAILABLE),
    destination: sessionDestination(context, state),
    meterFor: loadMeter.meterFor,
    transport: sessionTransport(state, relayOnly),
    unresolved: async () => false,
    ...retiring.channels(state, checkChannel),
    channelCurrent: checks.channelCurrent,
    ...retiring.undeliveredPort(state),
    ...retiring.overbilledPort(state),
    authorizeRequest: sessionAuthorization(state),
    verify: trustedQuote(context, state),
    receipt: sessionReceipts(context, state),
  };
  const manager = withChannelUsage(
    createBuyerSessionPool({
      ...common,
      ...waitingPorts(state),
      inspect: inspectPool,
      ...poolOpeningProbe(reconcile, credentialGateFor(state)),
      pool: () => checks.proving(chains.pool(role, poolDepositLimit(policy))),
      retiredTotals: () => retiredLegacyTotal(batchPoolPathsIn(process.env)),
      withdrawExpired: chains.withdraw(role),
    }),
    (nodeId, model) =>
      recordChannelModel(batchPoolPathsIn(process.env), nodeId, model),
    context.diagnostics,
  );
  state.activeRequest = manager.ownsRequest;
  state.opensSeller = manager.opensSeller;
  return {
    ...manager,
    checkChannel: retiring.check(state, checkChannel),
    ...checks.managed(manager),
    inspectChannel: pickerChannel(context, options, state, manager),
    pinned: pinnedConfirmation(context, options, state),
    retired: retiredConfirmation(context, options, state),
    ...keyCharges(
      context,
      options,
      !!policy.renewalBudgetAtomic && 'reconcile' in manager,
      manager.reconcile,
    ),
    previousSeller: () => previousSeller(Date.now),
    questionFor: questionBoundFor(loadMeter),
    ...sessionPreparation(context, loadMeter, policy, options),
  };
}
