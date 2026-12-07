// Prepares replacement terms and finishes the previous channel before replacement authority begins.
import { recountSessionInput } from '@gyblos/core/session-input';
import {
  matchBatchTerms,
  requiresAgentLimits,
} from '@gyblos/protocol/batch-channel';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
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
  UnsentChannelRequestError,
  UnsentSellerChoiceError,
  verifyOpeningQuote,
  type StartChannelWork,
} from './buyer-channel-prepare';
import { checkPreviousOpening, disconnectChannel } from './buyer-opening-state';
import { bounded } from './buyer-operation';
import { UnsentSellerBusyError } from './buyer-routing';
import type { Current, State } from './buyer-session';
import { checkWalletBalance } from './buyer-wallet-check';
import { getBackend } from './session-backend';
import {
  newSessionTerms,
  renewalPolicy,
  replacementConfigured,
  replacementNeedsConsent,
  replacementSpendingAuthority,
  replacementTerms,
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
async function replacementPermitted<Remote extends BatchDestination>(
  options: State<Remote>['options'],
  quote: SignedOfferV2,
) {
  return (
    !replacementNeedsConsent(options.policy) ||
    (await options.replacementAllowed?.(quote.offer.requestId)) === true
  );
}
async function unauthorizedStage<Remote extends BatchDestination>(
  options: State<Remote>['options'],
  opened: Current<Remote>,
  quote: SignedOfferV2,
) {
  if (
    !replacementNeedsConsent(options.policy) ||
    opened.financial.snapshot().channelId ||
    opened.financial.openingRecovery?.pending()
  )
    return false;
  const stored = await options.inspect();
  return (
    stored?.priorSpentAtomic !== undefined &&
    !(await replacementPermitted(options, quote))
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
  const policy = renewalPolicy(options.policy, switching);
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
  if (!canRenew && policy.renewalBudgetAtomic === undefined) {
    if (switching) throw new UnsentSellerBusyError(quote.offer.nodeId);
    return undefined;
  }
  if (!known && opened.financial.snapshot().channelId)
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
  if (options.policy.fundedChannelId)
    throw new UnsentSellerChoiceError(
      SESSION_CODES.REPLACEMENT_REQUIRED,
      quote.offer.nodeId,
    );
  if (!(await replacementPermitted(options, quote)))
    throw new UnsentSellerChoiceError(
      SESSION_CODES.REPLACEMENT_REQUIRED,
      quote.offer.nodeId,
    );
  const proposed = newSessionTerms(quote, policy, options.now());
  const stored = await options.inspect();
  if (replacementConfigured(policy))
    checkRenewalTerms(
      opened.terms,
      proposed,
      snapshot,
      options.now(),
      switching,
      canRenew,
      stored?.settledPartial === true,
      retired,
    );
  const verify = (terms: PaymentSessionTerms) =>
    verifyReplacementQuote(state, quote, terms);
  await verify(proposed);
  if (!stored || stored.pending) return sessionFail(SESSION_CODES.UNVERIFIED);
  if (stored.renewalLimitReached)
    throw new UnsentChannelLimitError(quote.offer.nodeId);
  const replacement = replacementTerms(
    policy,
    options.now,
    quote,
    stored.priorSpentAtomic,
  );
  if (snapshot.state !== SESSION_STATES.CLOSED || stored.settledPartial) {
    const expected = replacement(snapshot.cumulativeAtomic);
    if (replacementConfigured(policy))
      await checkWallet(state, opened, expected, signal, retired);
  }
  if (extended)
    await start(() =>
      checkReplacementLimits(opened, quote, proposed, signal, {
        options,
        switching,
      }),
    );
  const settlement = retired
    ? { chargedAtomic: snapshot.cumulativeAtomic }
    : await settlePrevious(snapshot, opened, signal, start);
  const terms = replacement(settlement?.chargedAtomic ?? '0');
  signal.throwIfAborted();
  await disconnectChannel(opened);
  return {
    channelId: snapshot.channelId,
    terms,
    retired,
    spentAtomic: settlement?.chargedAtomic ?? '0',
    verify: () => verify(terms),
  };
}

async function settlePrevious<Remote extends BatchDestination>(
  snapshot: SessionSnapshot,
  opened: Current<Remote>,
  signal: AbortSignal,
  start: StartChannelWork,
) {
  if (!snapshot.channelId) return undefined;
  return (
    (await opened.host.reconcile(signal)) ??
    start(() => opened.host.close(signal))
  );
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
  settledPartial: boolean,
  retired: boolean,
) {
  if (
    !canRenew ||
    (switching && !retired) ||
    (snapshot.state !== SESSION_STATES.OPEN &&
      !(settledPartial && snapshot.state === SESSION_STATES.CLOSED)) ||
    snapshot.reservedAtomic !== '0'
  )
    throw new UnsentSellerChoiceError(
      SESSION_CODES.STATUS_UNKNOWN,
      proposed.sellerNodeId,
    );
  if (!settledPartial && !retired && now >= previous.expiresAt)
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
) {
  const previous = opened.terms;
  const snapshot = opened.financial.snapshot();
  const backend = await state.backend;
  const available = await bounded(
    backend?.availableBalance?.(previous, signal) ?? Promise.resolve(null),
    signal,
  ).catch(() => null);
  signal.throwIfAborted();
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
  const replacement = replacementTerms(
    options.policy,
    options.now,
    quote,
    stored.priorSpentAtomic,
  )('0');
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
  await start(() =>
    renew(
      stored.snapshot.channelId,
      replacement,
      replacementSpendingAuthority(
        options.policy,
        stored.priorSpentAtomic ?? '0',
        '0',
      ),
      switching,
    ),
  );
  const renewed = await options.inspect();
  if (!renewed || renewed.notCreated || renewed.openingReturned)
    return sessionFail(SESSION_CODES.UNVERIFIED);
  return retry();
}
