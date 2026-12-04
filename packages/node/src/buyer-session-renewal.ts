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
import {
  grantMatchesRequest,
  OPENING_STATES,
  type OpeningGrant,
} from './desktop-opening';
import {
  newSessionTerms,
  replacementTerms,
  type BuyerSessionPolicy,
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
export async function verifyOpeningGrant<Remote extends BatchDestination>(
  options: State<Remote>['options'],
  quote: SignedOfferV2,
  input: FreeExecutionBuildInput,
) {
  const view = await options.openingGrant?.(quote.offer.requestId);
  if (!view?.grant) return;
  if (
    !grantMatchesRequest(view.grant, {
      previousChannelId: options.policy.fundedChannelId,
      sellerNodeId: quote.offer.nodeId,
      owner: quote.offer.owner,
      maxAtomic: quote.offer.maxAtomic,
      questionDigest: buyerQuestionDigest(
        input.messages,
        options.credentialId?.(quote.offer.requestId),
      ),
    })
  )
    throw new UnsentSellerChoiceError(
      SESSION_CODES.REPLACEMENT_REQUIRED,
      quote.offer.nodeId,
    );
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
  await verifyOpeningGrant(options, quote, input);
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
  const grant = await pinnedOpeningGrant(options, quote);
  const policy = grant ? cappedPolicy(options.policy, grant) : options.policy;
  const proposed = newSessionTerms(quote, policy, options.now());
  const stored = await options.inspect();
  if (options.policy.renewalBudgetAtomic !== undefined)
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
    if (options.policy.renewalBudgetAtomic !== undefined)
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
    verify: () => verify(terms),
  };
}

export async function pinnedOpeningGrant<Remote extends BatchDestination>(
  options: State<Remote>['options'],
  quote: SignedOfferV2,
): Promise<OpeningGrant | undefined> {
  if (!options.policy.fundedChannelId) return undefined;
  const view = await options.openingGrant?.(quote.offer.requestId);
  if (
    !view ||
    view.state !== OPENING_STATES.ARMED ||
    !view.grant ||
    !grantMatchesRequest(view.grant, {
      previousChannelId: options.policy.fundedChannelId,
      sellerNodeId: quote.offer.nodeId,
      owner: quote.offer.owner,
      maxAtomic: quote.offer.maxAtomic,
    })
  )
    throw new UnsentSellerChoiceError(
      SESSION_CODES.REPLACEMENT_REQUIRED,
      quote.offer.nodeId,
    );
  return view.grant;
}

export function cappedPolicy(
  policy: BuyerSessionPolicy,
  grant: OpeningGrant,
): BuyerSessionPolicy {
  const depositAtomic =
    BigInt(grant.depositAtomic) < BigInt(policy.depositAtomic)
      ? grant.depositAtomic
      : policy.depositAtomic;
  return {
    ...policy,
    depositAtomic,
    lifetimeMs: Math.min(policy.lifetimeMs, grant.lifetimeMs),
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
