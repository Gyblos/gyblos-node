// Prepares replacement terms and finishes the previous channel before replacement authority begins.
import { recountSessionInput } from '@gyblos/core/session-input';
import {
  BatchChannelError,
  matchBatchTerms,
  requiresAgentLimits,
} from '@gyblos/protocol/batch-channel';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  UnsentChannelLimitError,
  type PaymentSessionTerms,
  type SessionSnapshot,
} from '@gyblos/protocol/payment-session';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import { buyerQuestionDigest } from './batch-block-buyer';
import {
  prepareNewChannel,
  RefusedChannelPreparation,
  rejectUnreached,
  UnsentChannelRequestError,
  UnsentSellerChoiceError,
  verifyOpeningQuote,
  type StartChannelWork,
} from './buyer-channel-prepare';
import { UnopenedQuoteError } from './buyer-opening-retry';
import { remoteBusy } from './buyer-paid-error';
import { UnsentSellerBusyError } from './buyer-routing';
import type { Current, State } from './buyer-session';
import {
  replacementPermitted,
  unauthorizedStage,
} from './buyer-session-consent';
import { checkWalletBalance } from './buyer-wallet-check';
import {
  checkPreviousOpening,
  disconnectChannel,
} from './channel-reconcile-opening-state';
import { bounded } from './operation';
import { getBackend } from './session-backend';
import {
  newSessionTerms,
  opensNoChannel,
  replacementConfigured,
  replacementNeedsConsent,
} from './session-policy';

function retiredChannel<Remote extends BatchDestination>(
  options: State<Remote>['options'],
  opened: Current<Remote>,
) {
  const { channelId } = opened.financial.snapshot();
  return !!channelId && options.retired?.(channelId) === true;
}
export async function switchingPermitted<Remote extends BatchDestination>(
  options: State<Remote>['options'],
  opened: Current<Remote>,
  quote: SignedOfferV2,
) {
  return (
    retiredChannel(options, opened) ||
    (await options.switchingAllowed?.(quote.offer.requestId)) === true
  );
}
export async function verifyPreparationRefusal(
  error: unknown,
  inspect: State<BatchDestination>['options']['inspect'],
  sellerNodeId: string,
) {
  if (error instanceof RefusedChannelPreparation) {
    const stored = await inspect();
    if (!stored || stored.empty) throw new UnsentSellerBusyError(sellerNodeId);
  }
}
export async function verifyQuestion<Remote extends BatchDestination>(
  state: State<Remote>,
  quote: SignedOfferV2,
  input: FreeExecutionBuildInput,
  signal: AbortSignal,
) {
  const { options } = state;
  const checked = recountSessionInput(quote, input, options.meter);
  await bounded(options.verify(quote, signal), signal);
  if (await bounded(options.unresolved(), signal))
    return sessionFail(SESSION_CODES.UNVERIFIED);
  await checkInterruptedQuestion(
    options.inspect,
    input,
    options.credentialId?.(quote.offer.requestId),
    signal,
  );
  return requiresAgentLimits(checked.input);
}
export async function checkInterruptedQuestion(
  inspect: State<BatchDestination>['options']['inspect'],
  input: FreeExecutionBuildInput,
  keyId: string | undefined,
  signal: AbortSignal,
) {
  const stored = await bounded(inspect(), signal);
  if (
    stored?.interruptedQuestions?.includes(
      buyerQuestionDigest(input.messages, keyId),
    )
  )
    throw new UnsentSellerChoiceError(
      SESSION_CODES.STATUS_UNKNOWN,
      stored.terms.sellerNodeId,
    );
}
export async function prepareRenewal<Remote extends BatchDestination>(
  state: State<Remote>,
  opened: Current<Remote>,
  quote: SignedOfferV2,
  signal: AbortSignal,
  switching: boolean,
  canRenew: boolean,
  extended: boolean,
  start: StartChannelWork,
) {
  const options = state.options;
  const known = retiredChannel(options, opened);
  if (!switching && (await unauthorizedStage(options, opened, quote)))
    throw new UnsentSellerChoiceError(
      SESSION_CODES.REPLACEMENT_REQUIRED,
      quote.offer.nodeId,
    );
  if (
    !known &&
    (await checkPreviousOpening(state, opened, signal)) &&
    !switching &&
    options.now() < opened.terms.expiresAt
  )
    return undefined;
  if (!canRenew && options.policy.renewalBudgetAtomic === undefined) {
    if (switching) throw new UnsentSellerBusyError(quote.offer.nodeId);
    return undefined;
  }
  if (
    !known &&
    opened.financial.snapshot().channelId &&
    !(await options.channelCurrent?.(quote, signal))
  )
    await opened.host.reconcile(signal);
  const snapshot = opened.financial.snapshot();
  if (
    !known &&
    !switching &&
    canUseCurrent(opened.terms, snapshot, quote.offer.maxAtomic, options.now())
  )
    return undefined;
  if (!known && snapshot.channelId)
    await options.checkReusableChannel?.(quote, signal);
  const retired = known || retiredChannel(options, opened);
  if (opensNoChannel(options.policy))
    throw new UnsentSellerChoiceError(
      SESSION_CODES.REPLACEMENT_REQUIRED,
      quote.offer.nodeId,
    );
  if (!switching && !(await replacementPermitted(options, quote)))
    throw new UnsentSellerChoiceError(
      SESSION_CODES.REPLACEMENT_REQUIRED,
      quote.offer.nodeId,
    );
  const proposed = newSessionTerms(quote, options.policy, options.now());
  const stored = await options.inspect();
  if (!switching && replacementConfigured(options.policy))
    checkRenewalTerms(
      opened.terms,
      proposed,
      snapshot,
      options.now(),
      switching,
      canRenew,
      retired,
    );
  const verify = (terms: PaymentSessionTerms) =>
    verifyReplacementQuote(state, quote, terms);
  await verify(proposed);
  if (!stored || stored.pending) return sessionFail(SESSION_CODES.UNVERIFIED);
  if (stored.renewalLimitReached)
    throw new UnsentChannelLimitError(quote.offer.nodeId);
  const replacement = () =>
    newSessionTerms(quote, options.policy, options.now());
  if (snapshot.state !== SESSION_STATES.CLOSED) {
    const expected = replacement();
    if (switching || replacementConfigured(options.policy))
      await checkWallet(state, opened, expected, signal, retired, switching);
  }
  if (extended)
    await start(() =>
      checkReplacementLimits(opened, quote, proposed, signal, {
        options,
        switching,
      }),
    );
  if (!retired)
    await settlePrevious(snapshot, opened, signal, start, switching);
  const terms = replacement();
  signal.throwIfAborted();
  await disconnectChannel(opened);
  return {
    channelId: snapshot.channelId,
    terms,
    retired,
    verify: () => verify(terms),
  };
}

async function settlePrevious<Remote extends BatchDestination>(
  snapshot: SessionSnapshot,
  opened: Current<Remote>,
  signal: AbortSignal,
  start: StartChannelWork,
  switching: boolean,
) {
  if (!snapshot.channelId) return;
  try {
    if (await opened.host.reconcile(signal)) return;
    await start(() => opened.host.close(signal));
  } catch (cause) {
    if (
      switching ||
      signal.aborted ||
      !(cause instanceof BatchChannelError) ||
      remoteBusy(cause)
    )
      throw cause;
    rejectUnreached(opened.terms.sellerNodeId, cause);
    throw new UnsentChannelRequestError(opened.terms.sellerNodeId, cause);
  }
}

async function checkReplacementLimits<Remote extends BatchDestination>(
  opened: Current<Remote>,
  quote: SignedOfferV2,
  proposed: PaymentSessionTerms,
  signal: AbortSignal,
  {
    options,
    switching,
  }: { options: State<Remote>['options']; switching: boolean },
) {
  if (switching)
    await prepareNewChannel(options, quote, proposed, signal, true);
  else if (opened.financial.snapshot().state === SESSION_STATES.CLOSED)
    await opened.host.checkAgentLimits(quote, signal, proposed);
  else if (options.now() < opened.terms.expiresAt)
    await opened.host.checkAgentLimits(quote, signal);
}

async function verifyReplacementQuote<Remote extends BatchDestination>(
  state: State<Remote>,
  quote: SignedOfferV2,
  terms: PaymentSessionTerms,
) {
  try {
    await verifyOpeningQuote(state.options, quote, terms);
  } catch (error) {
    if (
      error instanceof BatchChannelError &&
      !error.remote &&
      error.code === PAID_EXECUTION_CODES.EXPIRED
    )
      throw new UnopenedQuoteError(quote.offer.nodeId);
    throw new UnsentChannelRequestError(quote.offer.nodeId, error);
  }
}

function canUseCurrent(
  terms: PaymentSessionTerms,
  snapshot: SessionSnapshot,
  maximum: string,
  now: number,
) {
  if (now >= terms.expiresAt) return false;
  if (!snapshot.channelId) return true;
  return (
    snapshot.state === SESSION_STATES.OPEN &&
    BigInt(snapshot.cumulativeAtomic) +
      BigInt(snapshot.reservedAtomic) +
      BigInt(maximum) <=
      BigInt(terms.depositAtomic)
  );
}

function checkRenewalTerms(
  previous: PaymentSessionTerms,
  proposed: PaymentSessionTerms,
  snapshot: SessionSnapshot,
  now: number,
  switching: boolean,
  canRenew: boolean,
  retired: boolean,
) {
  if (
    !canRenew ||
    (switching && !retired) ||
    snapshot.state !== SESSION_STATES.OPEN ||
    snapshot.reservedAtomic !== '0'
  )
    throw new UnsentSellerChoiceError(
      SESSION_CODES.STATUS_UNKNOWN,
      proposed.sellerNodeId,
    );
  if (!retired && now >= previous.expiresAt)
    throw new UnsentSellerChoiceError(
      SESSION_CODES.EXPIRED,
      proposed.sellerNodeId,
    );
  if (switching) return;
  try {
    matchBatchTerms(proposed, {
      ...previous,
      depositAtomic: proposed.depositAtomic,
      expiresAt: proposed.expiresAt,
    });
  } catch {
    throw new UnsentSellerChoiceError(
      SESSION_CODES.BINDING,
      proposed.sellerNodeId,
    );
  }
}

async function checkWallet<Remote extends BatchDestination>(
  state: State<Remote>,
  opened: Current<Remote>,
  next: PaymentSessionTerms,
  signal: AbortSignal,
  retired: boolean,
  unknownAllowed = false,
) {
  const previous = opened.terms;
  const snapshot = opened.financial.snapshot();
  const backend = await state.backend;
  const available = await bounded(
    backend?.availableBalance?.(previous, signal) ?? Promise.resolve(null),
    signal,
  ).catch(() => null);
  signal.throwIfAborted();
  if (available === null && unknownAllowed) return;
  if (available === null)
    throw new UnsentSellerChoiceError(
      SESSION_CODES.STATUS_UNKNOWN,
      next.sellerNodeId,
    );
  const refundable =
    snapshot.state === SESSION_STATES.CLOSED || retired
      ? 0n
      : BigInt(previous.depositAtomic) - BigInt(snapshot.cumulativeAtomic);
  if (BigInt(available) + refundable < BigInt(next.depositAtomic))
    throw new UnsentChannelLimitError(next.sellerNodeId);
  if (!unknownAllowed) await backend?.admitRenewal?.(next, retired);
}

export async function replaceReturned<Remote extends BatchDestination>(
  state: State<Remote>,
  quote: SignedOfferV2,
  stored: NonNullable<Awaited<ReturnType<State<Remote>['options']['inspect']>>>,
  signal: AbortSignal,
  start: StartChannelWork,
  extended: boolean,
  retry: () => Promise<Current<Remote>>,
): Promise<Current<Remote>> {
  const options = state.options;
  const replacement = newSessionTerms(quote, options.policy, options.now());
  if (
    replacementNeedsConsent(options.policy) &&
    (stored.openingReturned === true ||
      BigInt(stored.priorSpentAtomic ?? '0') > 0n) &&
    !(await replacementPermitted(options, quote))
  )
    throw new UnsentSellerChoiceError(
      SESSION_CODES.REPLACEMENT_REQUIRED,
      quote.offer.nodeId,
    );
  await verifyOpeningQuote(options, quote, replacement);
  const switching =
    stored.terms.sellerNodeId !== replacement.sellerNodeId &&
    (await options.switchingAllowed?.(quote.offer.requestId));
  const backend = await getBackend(state, signal, start);
  await checkWalletBalance(backend, replacement, signal);
  if (extended)
    await start(() =>
      prepareNewChannel(options, quote, replacement, signal, true),
    );
  const renew = backend.renew?.bind(backend);
  if (!renew) return sessionFail(SESSION_CODES.CLOSED);
  await start(() => renew(stored.snapshot.channelId, replacement, switching));
  const renewed = await options.inspect();
  if (!renewed || renewed.notCreated || renewed.openingReturned)
    return sessionFail(SESSION_CODES.UNVERIFIED);
  return retry();
}
