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

export {
  UnsentChannelCountError,
  UnsentChannelLimitError,
} from '@gyblos/protocol/payment-session';

export interface BuyerSessionPolicy {
  depositAtomic: string;
  renewalBudgetAtomic?: string;
  savedRenewalBudgetAtomic?: string;
  whenExhausted?: ChannelWhenExhausted;
  lifetimeMs: number;
  withdrawDelaySeconds: number;
  automaticChannels?: boolean;
  maxChannels?: number;
}
function checkModeCombination(
  whenExhausted: ChannelWhenExhausted | undefined,
  renewalBudgetAtomic: string | undefined,
  savedRenewalBudgetAtomic: string | undefined,
) {
  const inactive =
    whenExhausted === CHANNEL_WHEN_EXHAUSTED.ASK ||
    whenExhausted === CHANNEL_WHEN_EXHAUSTED.STOP;
  if (
    (whenExhausted === CHANNEL_WHEN_EXHAUSTED.CONTINUE &&
      renewalBudgetAtomic === undefined) ||
    (inactive && renewalBudgetAtomic !== undefined) ||
    (!inactive && savedRenewalBudgetAtomic !== undefined)
  )
    sessionFail();
}
export function parseBuyerSessionPolicy(value: unknown): BuyerSessionPolicy {
  try {
    if (!value || typeof value !== 'object') return sessionFail();
    const optional = Object.hasOwn(value, 'withdrawDelaySeconds');
    const hasBudget = Object.hasOwn(value, 'renewalBudgetAtomic');
    const hasSaved = Object.hasOwn(value, 'savedRenewalBudgetAtomic');
    const hasAuto = Object.hasOwn(value, 'automaticChannels');
    const hasMode = Object.hasOwn(value, 'whenExhausted');
    const hasMax = Object.hasOwn(value, 'maxChannels');
    const row = controlObject(value, [
      'depositAtomic',
      'lifetimeMs',
      ...(hasBudget ? ['renewalBudgetAtomic'] : []),
      ...(hasSaved ? ['savedRenewalBudgetAtomic'] : []),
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
    const savedRenewalBudgetAtomic = hasSaved
      ? positiveTotal(row.savedRenewalBudgetAtomic)
      : undefined;
    const whenExhausted = hasMode
      ? Object.values(CHANNEL_WHEN_EXHAUSTED).find(
          (mode) => mode === row.whenExhausted,
        )
      : undefined;
    if (hasMode && !whenExhausted) sessionFail();
    checkModeCombination(
      whenExhausted,
      renewalBudgetAtomic,
      savedRenewalBudgetAtomic,
    );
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
      ...(savedRenewalBudgetAtomic && { savedRenewalBudgetAtomic }),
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
  balance: bigint;
  available: bigint;
  target: bigint;
  refresh: () => Promise<bigint | null>;
}

export async function openingTerms(
  state: {
    admission: {
      reserved: Map<string, bigint>;
      releases: { freed: { heldFrom(sellerNodeId: string): bigint } };
    };
    options: { policy: Policy; now: () => number };
  },
  pool: BatchBuyerPool,
  quote: SignedOfferV2,
  signal: AbortSignal,
): Promise<{ terms: PaymentSessionTerms; shortfall?: DepositShortfall }> {
  const { options } = state;
  const { reserved, releases } = state.admission;
  const full = newSessionTerms(quote, options.policy, options.now());
  const spendable = await spendableOf(pool, full, signal);
  if (spendable === null) return { terms: full };
  const free = (atomic: string) => {
    const left = BigInt(atomic) - releases.freed.heldFrom(quote.offer.nodeId);
    return left > 0n ? left : 0n;
  };
  const available = free(spendable);
  const deposit = openingDepositAtomic(
    options.policy.depositAtomic,
    String(available),
    quote.offer.maxAtomic,
  );
  if (deposit === null)
    return {
      terms: full,
      shortfall: {
        balance: BigInt(spendable),
        available,
        target: openingFloorAtomic(quote.offer.maxAtomic),
        refresh: async () => {
          const updated = await spendableOf(pool, full, signal);
          return updated === null ? null : free(updated);
        },
      },
    };
  reserved.set(quote.offer.nodeId, BigInt(deposit));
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
