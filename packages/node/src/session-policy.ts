// Buyer-authorized reusable-session limits, independent of each quote's request ceiling.
import { PROTOCOL_FEE } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { gyblosFeeTreasury } from '@gyblos/config/chain';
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
  totalDepositAtomic?: string;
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
  hasTotal: boolean,
) {
  if (
    (whenExhausted === CHANNEL_WHEN_EXHAUSTED.CONTINUE &&
      renewalBudgetAtomic === undefined) ||
    ((whenExhausted === CHANNEL_WHEN_EXHAUSTED.ASK ||
      whenExhausted === CHANNEL_WHEN_EXHAUSTED.STOP) &&
      (renewalBudgetAtomic !== undefined || hasTotal))
  )
    sessionFail();
}
export function parseBuyerSessionPolicy(value: unknown): BuyerSessionPolicy {
  try {
    if (!value || typeof value !== 'object') return sessionFail();
    const optional = Object.hasOwn(value, 'withdrawDelaySeconds');
    const hasTotal = Object.hasOwn(value, 'totalDepositAtomic');
    const hasBudget = Object.hasOwn(value, 'renewalBudgetAtomic');
    const hasAuto = Object.hasOwn(value, 'automaticChannels');
    const hasMode = Object.hasOwn(value, 'whenExhausted');
    const hasMax = Object.hasOwn(value, 'maxChannels');
    const row = controlObject(value, [
      'depositAtomic',
      'lifetimeMs',
      ...(hasTotal ? ['totalDepositAtomic'] : []),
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
    checkModeCombination(whenExhausted, renewalBudgetAtomic, hasTotal);
    if (
      (renewalBudgetAtomic !== undefined &&
        (hasTotal || BigInt(renewalBudgetAtomic) < BigInt(depositAtomic))) ||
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
      ...(hasTotal
        ? { totalDepositAtomic: positiveTotal(row.totalDepositAtomic) }
        : {}),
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

function positiveTotal(value: unknown) {
  const total = controlAtomic(value);
  if (total === '0') return sessionFail();
  return total;
}

type DepositPolicy = Pick<
  BuyerSessionPolicy,
  'depositAtomic' | 'renewalBudgetAtomic' | 'whenExhausted'
>;
export function opensNoChannel(
  policy: Pick<BuyerSessionPolicy, 'whenExhausted'>,
) {
  return policy.whenExhausted === CHANNEL_WHEN_EXHAUSTED.STOP;
}
export function spendingAuthority(policy: DepositPolicy) {
  return policy.renewalBudgetAtomic ?? policy.depositAtomic;
}

export function poolDepositLimit(
  policy: Pick<
    BuyerSessionPolicy,
    'totalDepositAtomic' | 'renewalBudgetAtomic'
  >,
) {
  return policy.totalDepositAtomic ?? policy.renewalBudgetAtomic;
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

export function sellerSwitchPolicy<P extends DepositPolicy>(
  policy: P,
  switching: boolean,
): P {
  return switching && policy.whenExhausted === CHANNEL_WHEN_EXHAUSTED.ASK
    ? { ...policy, whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE }
    : policy;
}

export function replacementSpendingAuthority(
  policy: DepositPolicy,
  priorSpentAtomic: string,
  spent: string,
) {
  return policy.whenExhausted === CHANNEL_WHEN_EXHAUSTED.ASK
    ? String(
        BigInt(priorSpentAtomic) + BigInt(spent) + BigInt(policy.depositAtomic),
      )
    : spendingAuthority(policy);
}

export function checkChannelAuthority(
  policy: BuyerSessionPolicy,
  terms: PaymentSessionTerms,
  priorSpent: string,
  now: number,
  nodeId: string,
) {
  if (
    BigInt(terms.depositAtomic) > BigInt(policy.depositAtomic) ||
    (policy.whenExhausted !== CHANNEL_WHEN_EXHAUSTED.STOP &&
      policy.whenExhausted !== CHANNEL_WHEN_EXHAUSTED.ASK &&
      BigInt(priorSpent) + BigInt(terms.depositAtomic) >
        BigInt(spendingAuthority(policy))) ||
    terms.withdrawDelaySeconds > policy.withdrawDelaySeconds ||
    terms.protocolFeeBps !== PROTOCOL_FEE.bps ||
    terms.treasury !== gyblosFeeTreasury(terms.network) ||
    terms.expiresAt - now > policy.lifetimeMs
  )
    throw new UnsentChannelLimitError(nodeId);
}

export function remainingDepositAuthority(
  policy: DepositPolicy,
  priorSpentAtomic: string | undefined,
  spent: string,
) {
  if (policy.whenExhausted === CHANNEL_WHEN_EXHAUSTED.ASK)
    return BigInt(policy.depositAtomic);
  const cap = BigInt(policy.depositAtomic);
  const available =
    BigInt(spendingAuthority(policy)) -
    BigInt(priorSpentAtomic ?? '0') -
    BigInt(spent);
  return available < cap ? available : cap;
}

export function replacementTerms(
  policy: BuyerSessionPolicy,
  now: () => number,
  quote: SignedOfferV2,
  priorSpentAtomic?: string,
) {
  return (spent: string) => {
    return newSessionTerms(
      quote,
      {
        ...policy,
        depositAtomic: String(
          remainingDepositAuthority(policy, priorSpentAtomic, spent),
        ),
      },
      now(),
    );
  };
}
