// Buyer-authorized reusable-session limits, independent of each quote's request ceiling.
import { PROTOCOL_FEE } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { gyblosFeeTreasury } from '@gyblos/config/chain';
import type { BatchBuyerPool } from '@gyblos/payments-upto/batch-session';
import { matchBatchTerms } from '@gyblos/protocol/batch-channel';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import {
  controlAtomic,
  controlInteger,
  controlObject,
} from '@gyblos/protocol/control-validation';
import {
  SESSION_CODES,
  sessionFail,
  UnsentChannelLimitError,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import {
  CHANNEL_WHEN_EXHAUSTED,
  type ChannelWhenExhausted,
} from './buyer-init-constants';
import { UnfundedChannelError } from './buyer-paid-error';

export {
  UnsentChannelCountError,
  UnsentChannelLimitError,
} from '@gyblos/protocol/payment-session';

export interface BuyerSessionPolicy {
  depositAtomic: string;
  renewalBudgetAtomic?: string;
  whenExhausted?: ChannelWhenExhausted;
  lifetimeMs: number;
  withdrawDelaySeconds: number;
  automaticChannels?: boolean;
  maxChannels?: number;
}
function checkModeCombination(
  whenExhausted: ChannelWhenExhausted | undefined,
  renewalBudgetAtomic: string | undefined,
) {
  if (
    (whenExhausted === CHANNEL_WHEN_EXHAUSTED.CONTINUE &&
      renewalBudgetAtomic === undefined) ||
    ((whenExhausted === CHANNEL_WHEN_EXHAUSTED.ASK ||
      whenExhausted === CHANNEL_WHEN_EXHAUSTED.STOP) &&
      renewalBudgetAtomic !== undefined)
  )
    sessionFail();
}
export function parseBuyerSessionPolicy(value: unknown): BuyerSessionPolicy {
  try {
    if (!value || typeof value !== 'object') return sessionFail();
    const optional = Object.hasOwn(value, 'withdrawDelaySeconds');
    const hasBudget = Object.hasOwn(value, 'renewalBudgetAtomic');
    const hasAuto = Object.hasOwn(value, 'automaticChannels');
    const hasMode = Object.hasOwn(value, 'whenExhausted');
    const hasMax = Object.hasOwn(value, 'maxChannels');
    const row = controlObject(value, [
      'depositAtomic',
      'lifetimeMs',
      ...(hasBudget ? ['renewalBudgetAtomic'] : []),
      ...(optional ? ['withdrawDelaySeconds'] : []),
      ...(hasAuto ? ['automaticChannels'] : []),
      ...(hasMode ? ['whenExhausted'] : []),
      ...(hasMax ? ['maxChannels'] : []),
    ]);
    if (hasAuto && typeof row.automaticChannels !== 'boolean') sessionFail();
    const depositAtomic = controlAtomic(row.depositAtomic);
    const renewalBudgetAtomic = hasBudget
      ? positiveTotal(row.renewalBudgetAtomic)
      : undefined;
    const whenExhausted = hasMode
      ? Object.values(CHANNEL_WHEN_EXHAUSTED).find(
          (mode) => mode === row.whenExhausted,
        )
      : undefined;
    if (hasMode && !whenExhausted) sessionFail();
    checkModeCombination(whenExhausted, renewalBudgetAtomic);
    if (
      (renewalBudgetAtomic !== undefined &&
        BigInt(renewalBudgetAtomic) < BigInt(depositAtomic)) ||
      depositAtomic === '0' ||
      BigInt(depositAtomic) > BigInt(BATCH_SESSION_DEFAULTS.maxDepositAtomic)
    )
      sessionFail();
    return {
      depositAtomic,
      automaticChannels: hasAuto
        ? row.automaticChannels === true
        : BATCH_SESSION_DEFAULTS.automaticChannels,
      ...(renewalBudgetAtomic && { renewalBudgetAtomic }),
      ...(whenExhausted && { whenExhausted }),
      ...(hasMax && {
        maxChannels: controlInteger(
          row.maxChannels,
          1,
          BATCH_SESSION_DEFAULTS.maxSessions,
        ),
      }),
      lifetimeMs: controlInteger(
        row.lifetimeMs,
        BATCH_SESSION_DEFAULTS.minLifetimeMs,
        BATCH_SESSION_DEFAULTS.maxLifetimeMs,
      ),
      withdrawDelaySeconds: controlInteger(
        optional
          ? row.withdrawDelaySeconds
          : BATCH_SESSION_DEFAULTS.withdrawDelaySeconds,
        BATCH_SESSION_DEFAULTS.withdrawDelaySeconds,
        BATCH_SESSION_DEFAULTS.maxWithdrawDelaySeconds,
      ),
    };
  } catch {
    return sessionFail();
  }
}
export function sessionTerms(
  quote: SignedOfferV2,
  input: BuyerSessionPolicy,
  now: number,
): PaymentSessionTerms {
  const policy = parseBuyerSessionPolicy(input);
  const offer = quote.offer;
  if (
    !Number.isSafeInteger(now) ||
    now < 0 ||
    BigInt(offer.maxAtomic) > BigInt(policy.depositAtomic)
  )
    return sessionFail(SESSION_CODES.LIMIT);
  const terms = {
    buyer: offer.buyer,
    buyerNodeId: offer.buyerNodeId,
    owner: offer.owner,
    sellerNodeId: offer.nodeId,
    network: offer.network,
    mint: offer.mint,
    payTo: offer.payTo,
    feePayer: offer.feePayer,
    authorizer: offer.authorizer,
    treasury:
      gyblosFeeTreasury(offer.network) ?? sessionFail(SESSION_CODES.BINDING),
    protocolFeeBps: PROTOCOL_FEE.bps,
    depositAtomic: policy.depositAtomic,
    expiresAt: now + policy.lifetimeMs,
    withdrawDelaySeconds: policy.withdrawDelaySeconds,
  };
  return matchBatchTerms(terms, terms);
}

// Existing journals retain their original terms; only fresh generations require a minimum deposit.
export function newSessionTerms(
  quote: SignedOfferV2,
  policy: BuyerSessionPolicy,
  now: number,
) {
  const available = BigInt(policy.depositAtomic);
  if (
    available < BigInt(BATCH_SESSION_DEFAULTS.minDepositAtomic) ||
    available < BigInt(quote.offer.maxAtomic)
  )
    throw new UnsentChannelLimitError(quote.offer.nodeId);
  return sessionTerms(quote, policy, now);
}

export function openingDepositAtomic(
  depositAtomic: string,
  spendableAtomic: string,
  questionAtomic: string,
): string | null {
  const spendable = BigInt(spendableAtomic);
  if (spendable >= BigInt(depositAtomic)) return depositAtomic;
  return spendable >= openingFloorAtomic(questionAtomic)
    ? String(spendable)
    : null;
}

export function openingFloorAtomic(questionAtomic: string): bigint {
  const minimum = BigInt(BATCH_SESSION_DEFAULTS.minDepositAtomic);
  const question = BigInt(questionAtomic);
  return question > minimum ? question : minimum;
}

export function mayFreeIdleDeposits(
  policy: Pick<BuyerSessionPolicy, 'whenExhausted' | 'automaticChannels'>,
) {
  return !opensNoChannel(policy) && !replacementNeedsConsent(policy);
}

type Policy = Parameters<typeof newSessionTerms>[1];

async function spendableOf(
  pool: BatchBuyerPool,
  terms: PaymentSessionTerms,
  signal: AbortSignal,
) {
  try {
    return (await pool.spendableBalance?.(terms, signal)) ?? null;
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

export interface DepositShortfall {
  available: bigint;
  target: bigint;
  refresh: () => Promise<bigint | null>;
}

interface OpeningState {
  admission: { reserved: Map<string, bigint> };
  options: { policy: Policy; now: () => number };
}
async function openingFunds(
  { admission, options }: OpeningState,
  pool: BatchBuyerPool,
  quote: SignedOfferV2,
  signal: AbortSignal,
) {
  const { depositAtomic } = options.policy;
  const full = newSessionTerms(quote, options.policy, options.now());
  const read = async () => {
    const spendable = await spendableOf(pool, full, signal);
    if (spendable === null) return null;
    let left = BigInt(spendable);
    for (const [id, held] of admission.reserved)
      if (id !== quote.offer.nodeId) left -= held;
    return left;
  };
  const available = await read();
  if (available === null) return { full, read };
  const { maxAtomic } = quote.offer;
  const deposit = openingDepositAtomic(
    depositAtomic,
    String(available),
    maxAtomic,
  );
  return { full, read, funds: { available, deposit } };
}
export function unfundedChannel(
  ...[state, pool, quote, signal]: Parameters<typeof openingFunds>
) {
  return async (error: unknown): Promise<never> => {
    if (!(error instanceof UnsentChannelLimitError)) throw error;
    const { funds } = await openingFunds(state, pool, quote, signal);
    throw funds?.deposit === null
      ? new UnfundedChannelError(quote.offer.nodeId)
      : error;
  };
}

export async function openingTerms(
  state: OpeningState,
  pool: BatchBuyerPool,
  quote: SignedOfferV2,
  signal: AbortSignal,
): Promise<{ terms: PaymentSessionTerms; shortfall?: DepositShortfall }> {
  const { options } = state;
  const { full, read, funds } = await openingFunds(state, pool, quote, signal);
  if (!funds) return { terms: full };
  const { available, deposit } = funds;
  if (deposit === null)
    return {
      terms: full,
      shortfall: {
        available,
        target: openingFloorAtomic(quote.offer.maxAtomic),
        refresh: read,
      },
    };
  state.admission.reserved.set(quote.offer.nodeId, BigInt(deposit));
  return {
    terms: newSessionTerms(
      quote,
      { ...options.policy, depositAtomic: deposit },
      options.now(),
    ),
  };
}
function positiveTotal(value: unknown) {
  const total = controlAtomic(value);
  if (total === '0') return sessionFail();
  return total;
}

export function opensNoChannel(
  policy: Pick<BuyerSessionPolicy, 'whenExhausted'>,
) {
  return policy.whenExhausted === CHANNEL_WHEN_EXHAUSTED.STOP;
}
export function poolDepositLimit(
  policy: Pick<BuyerSessionPolicy, 'renewalBudgetAtomic'>,
) {
  return policy.renewalBudgetAtomic;
}

export function replacementConfigured(
  policy: Pick<BuyerSessionPolicy, 'renewalBudgetAtomic' | 'whenExhausted'>,
) {
  return (
    policy.renewalBudgetAtomic !== undefined ||
    policy.whenExhausted === CHANNEL_WHEN_EXHAUSTED.ASK
  );
}

export function replacementNeedsConsent(
  policy: Pick<BuyerSessionPolicy, 'whenExhausted' | 'automaticChannels'>,
) {
  return (
    policy.whenExhausted === CHANNEL_WHEN_EXHAUSTED.ASK ||
    policy.automaticChannels === false
  );
}

export function checkChannelAuthority(
  policy: BuyerSessionPolicy,
  terms: PaymentSessionTerms,
  now: number,
  nodeId: string,
) {
  if (
    BigInt(terms.depositAtomic) > BigInt(policy.depositAtomic) ||
    terms.withdrawDelaySeconds > policy.withdrawDelaySeconds ||
    terms.protocolFeeBps !== PROTOCOL_FEE.bps ||
    terms.treasury !== gyblosFeeTreasury(terms.network) ||
    terms.expiresAt - now > policy.lifetimeMs
  )
    throw new UnsentChannelLimitError(nodeId);
}
