// One explicitly authorized reusable session for shared buyer hosts; no selection or prompt retry.
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type { BatchStoredSession } from '@gyblos/payments-upto/batch-session';
import { BuyerApiKeyError } from '@gyblos/protocol/buyer-api-keys';
import { CONTROL_METERING_MODES } from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { ChatTokenizer } from '@gyblos/protocol/engine';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_CODES,
  sessionFail,
  type PaymentSessionTerms,
  type SessionBuyer,
} from '@gyblos/protocol/payment-session';
import type {
  BatchDestination,
  BatchEndpoint,
  BatchTarget,
} from '@gyblos/transport-iroh/batch-client';

import { createBuyerBatchSession } from './batch-buyer';
import type { BuyerBatchSessionOptions } from './batch-buyer-types';
import {
  channelTurnAuthority,
  prepareOpening,
  UnsentChannelRequestError,
  UnsentLongRequestError,
  verifyOpeningQuote,
  type PreparedChannel,
  type StartChannelWork,
} from './buyer-channel-prepare';
import { UnopenedQuoteError, UnsentOpeningError } from './buyer-opening-retry';
import type { SummaryResult } from './buyer-pool-summary';
import { UnsentSellerBusyError } from './buyer-routing';
import { refundableDeposit, spendableTerms } from './buyer-session-consent';
import {
  checkInterruptedQuestion,
  prepareRenewal,
  replaceReturned,
  switchingPermitted,
  verifyPreparationRefusal,
  verifyQuestion,
} from './buyer-session-renewal';
import { checkWalletBalance } from './buyer-wallet-check';
import {
  checkFundedChannel,
  checkPreviousOpening,
  disconnectChannel,
  disposeAbsent,
  heldOpeningPorts,
  reconcileOpened,
  waitBeforeQuestion,
} from './channel-reconcile-opening-state';
import { bounded } from './operation';
import { sessionApproval } from './session-accounting';
import { getBackend, type BuyerSessionBackend } from './session-backend';
import {
  checkChannelAuthority,
  newSessionTerms,
  opensNoChannel,
  parseBuyerSessionPolicy,
  replacementConfigured,
  UnsentChannelLimitError,
  type BuyerSessionPolicy,
} from './session-policy';

export {
  UnsentSellerChoiceError,
  UnsentChannelRequestError,
  UnsentLongRequestError,
  UnsentPausedSellerError,
} from './buyer-channel-prepare';
export interface BuyerSessionOptions<Remote extends BatchDestination> {
  // Known capability of the financial adapter. Unspecified adapters negotiate after construction.
  financialPermission?: BuyerBatchSessionOptions<Remote>['financialPermission'];
  authorizeRequest?: (
    quote: SignedOfferV2,
    signal: AbortSignal,
  ) => Promise<(() => Promise<void>) | undefined>;
  diagnostics?: BuyerBatchSessionOptions<Remote>['diagnostics'];
  credentialId?: BuyerBatchSessionOptions<Remote>['credentialId'];
  unsentRelease?: BuyerBatchSessionOptions<Remote>['unsentRelease'];
  stopping?: BuyerBatchSessionOptions<Remote>['stopping'];
  onDeclined?: BuyerBatchSessionOptions<Remote>['onDeclined'];
  onOverbilled?: BuyerBatchSessionOptions<Remote>['onOverbilled'];
  onOpeningProgress?: BuyerBatchSessionOptions<Remote>['onOpeningProgress'];
  beforeInference?: BuyerBatchSessionOptions<Remote>['beforeInference'];
  checkReusableChannel?: BuyerSessionOptions<Remote>['verify'];
  channelCurrent?(quote: SignedOfferV2, signal: AbortSignal): Promise<boolean>;
  retired?(channelId: string): boolean;
  idleSellers?(requestId: string): ReadonlySet<string> | undefined;
  retiredTotals?(): Promise<SummaryResult | undefined>;
  switchingAllowed?(requestId: string): Promise<boolean>;
  replacementAllowed?(requestId: string): Promise<boolean>;
  openingSupportsBlocks?: boolean;
  preparation?: PreparedChannel;
  recharger?: import('./session-backend').ChannelRecharger;
  onWaited?(requestId: string): void;
  receipt?: BuyerBatchSessionOptions<Remote>['receipt'];
  policy: BuyerSessionPolicy;
  inspect(signal?: AbortSignal): Promise<BatchStoredSession | undefined>;
  backend(): Promise<BuyerSessionBackend>;
  endpoint: BatchEndpoint<Remote>;
  destination(terms: PaymentSessionTerms): BatchTarget<Remote>;
  meter: ChatTokenizer;
  now: () => number;
  unresolved(): Promise<boolean>;
  verify(quote: SignedOfferV2, signal: AbortSignal): Promise<void>;
  transport?: BuyerBatchSessionOptions<Remote>['transport'];
}
export interface Current<Remote extends BatchDestination> {
  terms: PaymentSessionTerms;
  financial: SessionBuyer;
  host: ReturnType<typeof createBuyerBatchSession<Remote>>;
}
export interface State<Remote extends BatchDestination> {
  options: BuyerSessionOptions<Remote>;
  lifetime: AbortController;
  backend?: Promise<BuyerSessionBackend>;
  current?: Promise<Current<Remote>>;
  unreportedRenewal?: string;
  active: boolean;
  recharge?: import('./session-backend').RechargeState;
}
export { checkWalletBalance };
export type { BuyerSessionPermissionKey } from './buyer-session-permissions';
async function openCurrent<Remote extends BatchDestination>(
  state: State<Remote>,
  quote: SignedOfferV2 | undefined,
  signal: AbortSignal,
  start: StartChannelWork,
  extended: boolean,
): Promise<Current<Remote>> {
  const options = state.options;
  const stored = await bounded(options.inspect(signal), signal);
  checkFundedChannel(opensNoChannel(options.policy), stored, quote);
  if (stored?.notCreated || stored?.openingReturned) {
    if (!quote) return sessionFail(SESSION_CODES.CLOSED);
    return replaceReturned(state, quote, stored, signal, start, extended, () =>
      openCurrent(state, quote, signal, start, extended),
    );
  }
  const terms =
    stored?.terms ??
    (quote ? newSessionTerms(quote, options.policy, options.now()) : undefined);
  if (!terms) return sessionFail(SESSION_CODES.UNAVAILABLE);
  const destination = options.destination(terms);
  const backend = await getBackend(state, signal, start);
  signal.throwIfAborted();
  if (quote && !stored) await checkWalletBalance(backend, terms, signal);
  if (quote && !stored) await verifyOpeningQuote(options, quote, terms);
  const preparation =
    quote && !stored
      ? await prepareOpening(options, quote, terms, signal, extended, start)
      : options.preparation;
  signal.throwIfAborted();
  const financial = await start(() => backend.create(terms));
  try {
    if (signal.aborted || state.lifetime.signal.aborted)
      return sessionFail(SESSION_CODES.UNAVAILABLE);
    return {
      terms,
      financial,
      host: createBuyerBatchSession({
        ...options,
        preparation,
        settleInterrupted: replacementConfigured(options.policy),
        declared: quote?.offer.meteringMode === CONTROL_METERING_MODES.DECLARED,
        terms,
        buyer: financial,
        destination,
        observe: backend.observe,
      }),
    };
  } catch (error) {
    await financial.dispose();
    throw error;
  }
}
function current<Remote extends BatchDestination>(
  state: State<Remote>,
  quote: SignedOfferV2 | undefined,
  signal: AbortSignal,
  start: StartChannelWork = (work) => work(),
  extended = false,
) {
  if (!state.current) {
    const pending = openCurrent(state, quote, signal, start, extended);
    state.current = pending;
    void pending.catch(() => {
      if (state.current === pending) state.current = undefined;
    });
  }
  return bounded(state.current, signal);
}
async function run<Remote extends BatchDestination>(
  state: State<Remote>,
  quote: SignedOfferV2,
  input: FreeExecutionBuildInput,
  signal: AbortSignal,
  start: StartChannelWork,
  onDelta?: (text: string, reasoning?: boolean) => Promise<void>,
) {
  const { options } = state;
  const extended = await verifyQuestion(state, quote, input, signal);
  const opened = await current(state, quote, signal, start, extended);
  checkChannelAuthority(
    options.policy,
    opened.terms,
    options.now(),
    quote.offer.nodeId,
  );
  const switching =
    opened.terms.sellerNodeId !== quote.offer.nodeId ||
    opened.terms.owner !== quote.offer.owner;
  if (switching && !(await switchingPermitted(options, opened, quote)))
    throw new UnsentSellerBusyError(quote.offer.nodeId);
  await waitBeforeQuestion(state, opened, quote, signal);
  const renew = () =>
    renewable(state, opened, quote, signal, switching, start, extended);
  const ready = options.financialPermission
    ? await options.financialPermission(renew)
    : await renew();
  const before = ready.financial.snapshot();
  if (before.channelId) await options.checkReusableChannel?.(quote, signal);
  const value = await start(() =>
    ready.host.execute(quote, input, signal, onDelta),
  ).catch(async (error: unknown) => {
    await verifyPreparationRefusal(error, options.inspect, quote.offer.nodeId);
    if (
      error instanceof UnsentOpeningError &&
      error.code === SESSION_CODES.OPENING_ABSENT
    ) {
      await disposeAbsent(state, ready);
    }
    throw error;
  });
  const after = ready.financial.snapshot();
  const { depositAtomic, sellerNodeId } = spendableTerms(ready);
  options.recharger?.afterAnswer(state, ready, quote);
  const continued = state.unreportedRenewal === sellerNodeId;
  state.unreportedRenewal = undefined;
  return {
    value,
    approval: sessionApproval({
      approvedAtomic: String(
        BigInt(after.cumulativeAtomic) - BigInt(before.cumulativeAtomic),
      ),
      cumulativeAtomic: after.cumulativeAtomic,
      depositAtomic,
      ...(continued && { continuation: { depositAtomic, sellerNodeId } }),
    }),
  };
}
async function renewable<Remote extends BatchDestination>(
  state: State<Remote>,
  opened: Current<Remote>,
  quote: SignedOfferV2,
  signal: AbortSignal,
  switching: boolean,
  start: StartChannelWork,
  extended: boolean,
) {
  const backend = await state.backend!;
  const plan = await prepareRenewal(
    state,
    opened,
    quote,
    signal,
    switching,
    !!backend.renew,
    extended,
    start,
  ).catch((cause: unknown) => {
    if (signal.aborted || !switching) throw cause;
    if (
      cause instanceof BuyerApiKeyError ||
      cause instanceof UnsentLongRequestError ||
      cause instanceof UnsentSellerBusyError ||
      cause instanceof UnopenedQuoteError ||
      cause instanceof UnsentChannelLimitError
    )
      throw cause;
    throw new UnsentChannelRequestError(quote.offer.nodeId, cause);
  });
  if (!plan) return opened;
  state.current = undefined;
  const refundable = refundableDeposit(opened, plan.retired);
  await checkWalletBalance(backend, plan.terms, signal, refundable);
  await start(() =>
    backend.renew!(plan.channelId, plan.terms, switching, plan.retired),
  );
  state.unreportedRenewal = switching ? undefined : plan.terms.sellerNodeId;
  signal.throwIfAborted();
  await plan.verify();
  return current(state, quote, signal, start);
}
async function unresolved<Remote extends BatchDestination>(
  state: State<Remote>,
) {
  if (await state.options.unresolved()) return true;
  const limit = () =>
    AbortSignal.any([
      state.lifetime.signal,
      AbortSignal.timeout(BATCH_SESSION_DEFAULTS.operationMs),
    ]);
  let stored = await state.options.inspect();
  if (stored?.pending && stored.recoverable) {
    const signal = limit();
    try {
      await (
        await current(state, undefined, signal)
      ).host.recoverApproval(signal);
    } catch {
      // A disconnected seller may already have settled; only independent proof can clear uncertainty.
    }
    stored = await state.options.inspect();
  }
  if (stored?.pending) {
    const signal = limit();
    await (await current(state, undefined, signal)).host.reconcile(signal);
    stored = await state.options.inspect();
  }
  return stored?.pending ?? false;
}
export function createBuyerSessionManager<Remote extends BatchDestination>(
  input: BuyerSessionOptions<Remote>,
) {
  const options = { ...input, policy: parseBuyerSessionPolicy(input.policy) };
  const state: State<Remote> = {
    options,
    lifetime: new AbortController(),
    active: false,
  };
  return {
    checkInterruptedQuestion: (
      input: FreeExecutionBuildInput,
      keyId: string | undefined,
      signal: AbortSignal,
    ) => checkInterruptedQuestion(options.inspect, input, keyId, signal),
    unresolved: () => unresolved(state),
    async execute(
      quote: SignedOfferV2,
      data: FreeExecutionBuildInput,
      signal: AbortSignal,
      onDelta?: (text: string, reasoning?: boolean) => Promise<void>,
    ) {
      if (state.active) return sessionFail(SESSION_CODES.BUSY);
      const currentSignal = AbortSignal.any([signal, state.lifetime.signal]);
      const authority = channelTurnAuthority(
        options.authorizeRequest,
        quote,
        currentSignal,
      );
      state.active = true;
      try {
        return await run(
          state,
          quote,
          data,
          currentSignal,
          authority.start,
          onDelta,
        );
      } finally {
        await authority.settled();
        state.active = false;
      }
    },
    async open(quote: SignedOfferV2, signal: AbortSignal) {
      const opened = await current(state, quote, signal);
      await opened.host.open(quote, signal);
    },
    async checkOpening(signal: AbortSignal) {
      const opened = await current(state, undefined, signal);
      return checkPreviousOpening(state, opened, signal);
    },
    ...heldOpeningPorts(state, (signal) => current(state, undefined, signal)),
    async reconcile(signal: AbortSignal) {
      const stored = await bounded(options.inspect(signal), signal);
      if (!stored || stored.notCreated) return undefined;
      return reconcileOpened(await current(state, undefined, signal), signal);
    },
    async settle(signal: AbortSignal, closeMs?: number, byOwner = true) {
      const stored = await bounded(options.inspect(signal), signal);
      if (!stored || stored.notCreated) return undefined;
      const { financial, host } = await current(state, undefined, signal);
      if (byOwner) await financial.closedByOwner?.();
      await options.recharger?.stop(state);
      return (await host.reconcile(signal)) ?? host.close(signal, closeMs);
    },
    async close() {
      state.lifetime.abort();
      await options.recharger?.stop(state);
      const opened = await state.current?.catch(() => undefined);
      if (opened) await disconnectChannel(opened);
    },
  };
}
