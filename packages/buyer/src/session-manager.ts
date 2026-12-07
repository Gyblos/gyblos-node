// Composes single-channel or shared-budget buyer sessions; all financial state stays in the adapter.
import type { AsyncLocalStorage } from 'node:async_hooks';

import {
  batchPoolPathsIn,
  batchSessionPathsIn,
} from '@gyblos/config/home-payments';
import type { BuyerApiKeyOperation } from '@gyblos/node/buyer-api-keys';
import {
  createBuyerSessionManager,
  UnsentSellerChoiceError,
  type BuyerSessionOptions,
  type BuyerSessionPermissionKey,
} from '@gyblos/node/buyer-session';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { BUYER_PAYMENT_REVIEW } from '@gyblos/node/constants';
import { desktopOpening } from '@gyblos/node/desktop-opening';
import { UnsentChannelLimitError } from '@gyblos/node/session-policy';
import {
  batchSessionTerminal,
  inspectBatchPool,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { canonicalJson } from '@gyblos/protocol';
import { batchFail } from '@gyblos/protocol/batch-channel';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { BUYER_KEY_CODES, buyerKeyFail } from '@gyblos/protocol/buyer-api-keys';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { ChatTokenizer } from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

import { reserveApiKey } from './api-key-execution';
import {
  paidChannelEligibility,
  replacementConfirmedFor,
  sellerReplacementAuthorized,
} from './channel-eligibility';
import {
  permitsWinner,
  relayAllowed,
  selectWinner,
  sellerAddress,
} from './free-selection';
import type { BuyerExecutionFactory } from './free-startup';
import { verifyBuyerIdentity } from './identity';
import {
  dispatchSent,
  dispatchWrite,
  type ChatRequestDispatch,
} from './model-routes';
import { pinnedFallback } from './pinned-policy';
import { pinnedConfirmation } from './pinned-selection';
import { restoredSellerAddress } from './seller-address';
import { keyProof } from './session-key-proof';
import {
  createSessionPreflight,
  prepareChosenMeter,
  sessionChains,
  sessionMeter,
  type BuyerStartupOptions,
} from './session-requirements';
import * as retiring from './session-retirement';

type Context = Parameters<BuyerExecutionFactory>[0];
type BuyerSession = BuyerSessionOptions<ReturnType<typeof sellerAddress>>;
type Transport = NonNullable<BuyerSession['transport']>;
type SelectionEntry = Awaited<ReturnType<typeof selectWinner>> & {
  permission?: BuyerApiKeyOperation;
  replacementConfirmed?: boolean;
  progress?: () => void;
  dispatch?: ChatRequestDispatch;
};

export interface SessionState extends retiring.RetirementState {
  activeRequest?: (id: string, seller: string) => boolean;
  openingIntent?: AsyncLocalStorage<string | undefined>;
  selections: Map<string, SelectionEntry>;
  sending: Map<string, () => void>;
  meter?: ChatTokenizer;
}
function trustedQuote(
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
      !(await permitsWinner(prepared, selected, Date.now())) ||
      !(await verifyBuyerIdentity(prepared.identity, seller, signal))
    )
      return sessionFail(SESSION_CODES.UNVERIFIED);
    signal.throwIfAborted();
  };
}
function activeMeter(state: SessionState): ChatTokenizer {
  const current = () => {
    if (!state.meter) return sessionFail();
    return state.meter;
  };
  return {
    input: (text) => current().input(text),
    chat: (messages, tools, choice) => current().chat(messages, tools, choice),
    output: (text, calls) => {
      const meter = current();
      if (!meter.output) return batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
      return meter.output(text, calls);
    },
    count: (text) => current().count(text),
    get stablePrefix() {
      const meter = state.meter;
      return meter?.stablePrefix?.bind(meter);
    },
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
  policy: NonNullable<Context['prepared']['config']['session']>,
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
    if (
      !seller &&
      !selected &&
      !prepared.identity &&
      policy.totalDepositAtomic === undefined
    )
      return sessionFail(SESSION_CODES.BINDING);
    const known = seller ?? selected;
    return known
      ? sellerAddress(known, relayOnly)
      : restoredSellerAddress(terms.sellerNodeId, terms.owner, relayOnly);
  };
}
export function desktopPermissions(state: SessionState, paidAuto: boolean) {
  return {
    financialPermission(run) {
      const id = state.openingIntent?.getStore();
      return id ? desktopOpening(process.env).whileArmed(id, run) : run();
    },
    switchingAllowed: (requestId) =>
      sellerReplacementAuthorized(
        paidAuto,
        !!state.selections.get(requestId)?.permission,
        state.openingIntent?.getStore(),
      ),
    replacementAllowed: async (requestId) => {
      const intent = state.openingIntent?.getStore();
      return (
        state.selections.get(requestId)?.replacementConfirmed === true &&
        !!intent &&
        desktopOpening(process.env).armed(intent)
      );
    },
    onDeclined: async () => {
      const intent = state.openingIntent?.getStore();
      if (intent) await desktopOpening(process.env).declined(intent);
    },
    beforeInference: async (id, ref, executionDigest) => {
      const selected = state.selections.get(id);
      dispatchSent(selected?.dispatch);
      await selected?.permission?.bindExecution(id, executionDigest);
      const intent = state.openingIntent?.getStore();
      if (intent) await desktopOpening(process.env).consume(intent, ref);
    },
  } satisfies Pick<BuyerSession, BuyerSessionPermissionKey>;
}
async function previousSeller(
  policy: NonNullable<Context['prepared']['config']['session']>,
  inspect: typeof inspectSingle,
) {
  if (policy.totalDepositAtomic !== undefined) return undefined;
  const stored = await inspect();
  if (!stored) return undefined;
  const partial =
    !!policy.renewalBudgetAtomic && stored.settledPartial === true;
  return partial || !batchSessionTerminal(stored)
    ? { nodeId: stored.terms.sellerNodeId, partial }
    : undefined;
}
function inspectSingle() {
  return inspectBatchSession(batchSessionPathsIn(process.env, P2P_ROLES.BUYER));
}
function pickerChannel(
  context: Context,
  options: BuyerStartupOptions,
  state: SessionState,
) {
  const config = context.prepared.config;
  const observe = retiring.observe(state, options, context.role.rpcUrl);
  return (choice: BuyerSellerChoice, signal: AbortSignal) => {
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
    return paidChannelEligibility(
      process.env,
      {
        ...choice,
        payer: context.role.buyer,
        network: config.request.network,
        mint: config.request.asset,
        maxAtomic: config.request.maxAtomic,
        renewalPolicy: config.session,
        pinnedNodeId: config.pinnedNodeId,
        activeRequest: state.activeRequest,
      },
      options.channelClock ?? Date.now,
      observe,
      signal,
    );
  };
}
function checkSelectedChannel(
  context: Context,
  options: BuyerStartupOptions,
  state: SessionState,
) {
  const { config } = context.prepared;
  const observe = retiring.observe(state, options, context.role.rpcUrl);
  return async (
    quote: SignedOfferV2,
    signal: AbortSignal,
    intent = state.openingIntent?.getStore(),
    delegated = !!state.selections.get(quote.offer.requestId)?.permission,
    confirmed = false,
  ) => {
    const result = await paidChannelEligibility(
      process.env,
      {
        ...quote.offer,
        payer: quote.offer.buyer,
        pinnedNodeId: pinnedFallback(config) ? undefined : config.pinnedNodeId,
        renewalPolicy: config.session,
        replacementAuthorized: await sellerReplacementAuthorized(
          config.discovery?.paidAuto === true ||
            config.session?.automaticChannels !== false,
          delegated,
          intent,
        ),
        replacementConfirmed: await replacementConfirmedFor(
          confirmed,
          delegated,
          intent,
          quote.offer.nodeId,
          async () =>
            config.session?.totalDepositAtomic === undefined
              ? (await inspectSingle())?.terms.sellerNodeId
              : undefined,
        ),
        activeRequest: state.activeRequest,
      },
      options.channelClock ?? Date.now,
      observe,
      AbortSignal.any([
        signal,
        AbortSignal.timeout(BUYER_PAYMENT_REVIEW.deadlineMs),
      ]),
    );
    if (result.blocker === BUYER_KEY_CODES.REVIEW)
      return buyerKeyFail(result.blocker);
    if (result.blocker)
      throw result.blocker === SESSION_CODES.LIMIT
        ? new UnsentChannelLimitError(quote.offer.nodeId)
        : new UnsentSellerChoiceError(result.blocker, quote.offer.nodeId);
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
async function unresolvedPool(totalDepositAtomic: string | undefined) {
  if (totalDepositAtomic !== undefined) return false;
  return (
    await inspectBatchPool(batchPoolPathsIn(process.env), {
      includeLegacy: false,
    })
  ).some(
    (entry) =>
      !entry.stored || entry.uncertain || !batchSessionTerminal(entry.stored),
  );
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
export { sessionTransport };
export function makeManager(
  context: Context,
  options: BuyerStartupOptions,
  policy: NonNullable<Context['prepared']['config']['session']>,
  state: SessionState,
) {
  const { prepared, role, endpoint, relayOnly } = context;
  const pooled = policy.totalDepositAtomic !== undefined;
  const child = pooled ? options.pool : options.batch;
  const checkChannel = checkSelectedChannel(context, options, state);
  const chains = sessionChains(options);
  const common: Parameters<
    typeof createBuyerSessionManager<ReturnType<typeof sellerAddress>>
  >[0] = {
    policy,
    diagnostics: context.diagnostics,
    unsentRelease: (id) => state.selections.get(id)?.permission?.releaseUnsent,
    ...desktopPermissions(state, prepared.config.discovery?.paidAuto === true),
    openingSupportsBlocks: child === undefined ? true : undefined,
    endpoint,
    now: Date.now,
    inspect: inspectSingle,
    backend: async () => chains.batch(role),
    destination: sessionDestination(context, state, policy),
    meter: activeMeter(state),
    transport: sessionTransport(state, relayOnly),
    unresolved: () => unresolvedPool(policy.totalDepositAtomic),
    ...retiring.channels(state, checkChannel),
    authorizeRequest: sessionAuthorization(state),
    credentialId: (id) => state.selections.get(id)?.permission?.keyId,
    verify: trustedQuote(context, state),
    receipt: sessionReceipts(context, state),
  };
  const manager =
    policy.totalDepositAtomic !== undefined
      ? createBuyerSessionPool({
          ...common,
          inspect: () => inspectBatchPool(batchPoolPathsIn(process.env)),
          pool: () => chains.pool(role, policy.totalDepositAtomic!),
        })
      : createBuyerSessionManager(common);
  if ('ownsRequest' in manager) state.activeRequest = manager.ownsRequest;
  const loadMeter = sessionMeter(prepared.config.request.maxAtomic, options);
  const check = createSessionPreflight(
    loadMeter,
    policy,
    () => context.endpoint.id().toString(),
    options.payer,
  );
  return {
    ...manager,
    checkChannel: retiring.check(state, checkChannel),
    inspectChannel: pickerChannel(context, options, state),
    pinned: pinnedConfirmation(context, options, state),
    confirmKeyCharge: keyProof(
      context,
      options,
      policy.renewalBudgetAtomic && 'reconcile' in manager
        ? manager.reconcile
        : undefined,
      manager.reconcile,
    ),
    previousSeller: () => previousSeller(policy, common.inspect),
    preparePaidChat: async () => {
      await loadMeter();
    },
    prepareChoice: (expiresAt: number, signal: AbortSignal) =>
      prepareChosenMeter(expiresAt, loadMeter, signal),
    async preflight(...args: Parameters<typeof check>) {
      // A declared quote loads no meter; keep the one a recounted quote loaded.
      const meter = await check(...args);
      if (meter) state.meter = meter;
    },
  };
}
