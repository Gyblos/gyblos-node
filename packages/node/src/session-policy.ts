// Buyer-authorized reusable-session limits, independent of each quote's request ceiling.
import { PROTOCOL_FEE } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { gyblosFeeTreasury } from '@gyblos/config/chain';
import type {
  BatchBuyerPool,
  BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import { matchBatchTerms } from '@gyblos/protocol/batch-channel';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import {
  controlAtomic,
  controlInteger,
  controlObject,
} from '@gyblos/protocol/control-validation';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  UnsentChannelLimitError,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import {
  CHANNEL_WHEN_EXHAUSTED,
  type ChannelWhenExhausted,
} from './buyer-init-constants';
import { UnsentBalanceFreeingError } from './buyer-paid-error';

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

export function refundableAtomic(entry: BatchPoolEntry): bigint {
  return (
    BigInt(entry.terms.depositAtomic) -
    BigInt(entry.stored?.snapshot.cumulativeAtomic ?? '0')
  );
}

interface IdleQuery {
  sellerNodeId: string;
  now: number;
  busy(sellerNodeId: string): boolean;
}
function idleOpen(entry: BatchPoolEntry, query: IdleQuery) {
  const stored = entry.stored;
  return (
    stored !== undefined &&
    entry.terms.sellerNodeId !== query.sellerNodeId &&
    !query.busy(entry.terms.sellerNodeId) &&
    !entry.legacy &&
    entry.ready &&
    entry.requestId === null &&
    !entry.uncertain &&
    !stored.pending &&
    !stored.recoverable &&
    !stored.settledPartial &&
    !stored.openingPending &&
    !stored.openingReturned &&
    !stored.notCreated &&
    !stored.released &&
    !stored.empty &&
    stored.snapshot.state === SESSION_STATES.OPEN &&
    stored.snapshot.channelId !== '' &&
    stored.snapshot.reservedAtomic === '0' &&
    query.now < entry.terms.expiresAt &&
    refundableAtomic(entry) > 0n
  );
}
export function idleOpenChannels(
  entries: readonly BatchPoolEntry[],
  query: IdleQuery,
): BatchPoolEntry[] {
  return entries
    .filter((entry) => idleOpen(entry, query))
    .sort(
      (earlier, later) =>
        (earlier.stored?.lastActivity ?? 0) -
          (later.stored?.lastActivity ?? 0) ||
        earlier.terms.sellerNodeId.localeCompare(later.terms.sellerNodeId),
    );
}

interface IdleRelease {
  sellerNodeId: string;
  candidates: readonly BatchPoolEntry[];
  available: bigint;
  target: bigint;
  signal: AbortSignal;
  close(entry: BatchPoolEntry): Promise<{ refundedAtomic: string } | undefined>;
}
export async function freeIdleDeposits(input: IdleRelease): Promise<bigint> {
  const { sellerNodeId, candidates, target, signal, close } = input;
  let available = input.available;
  const freeable = candidates.reduce(
    (total, entry) => total + refundableAtomic(entry),
    0n,
  );
  if (available + freeable < target) return available;
  for (const entry of candidates) {
    if (available >= target) break;
    let settlement: { refundedAtomic: string } | undefined;
    try {
      settlement = await close(entry);
    } catch {
      signal.throwIfAborted();
      throw new UnsentBalanceFreeingError(sellerNodeId);
    }
    if (settlement === undefined)
      throw new UnsentBalanceFreeingError(sellerNodeId);
    available += BigInt(settlement.refundedAtomic);
  }
  return available;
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

export async function openingTerms(
  state: {
    admission: { reserved: Map<string, bigint> };
    options: { policy: Policy; now: () => number };
  },
  pool: BatchBuyerPool,
  quote: SignedOfferV2,
  signal: AbortSignal,
  release?: (available: bigint, target: bigint) => Promise<bigint>,
) {
  const { options } = state;
  const { reserved } = state.admission;
  const full = newSessionTerms(quote, options.policy, options.now());
  const spendable = await spendableOf(pool, full, signal);
  if (spendable === null) return full;
  let held = 0n;
  for (const [id, atomic] of reserved)
    if (id !== quote.offer.nodeId) held += atomic;
  let available = BigInt(spendable) - held;
  let deposit = openingDepositAtomic(
    options.policy.depositAtomic,
    String(available),
    quote.offer.maxAtomic,
  );
  if (deposit === null && release) {
    available = await release(
      available,
      openingFloorAtomic(quote.offer.maxAtomic),
    );
    deposit = openingDepositAtomic(
      options.policy.depositAtomic,
      String(available),
      quote.offer.maxAtomic,
    );
  }
  if (deposit === null) return full;
  reserved.set(quote.offer.nodeId, BigInt(deposit));
  return newSessionTerms(
    quote,
    { ...options.policy, depositAtomic: deposit },
    options.now(),
  );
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
