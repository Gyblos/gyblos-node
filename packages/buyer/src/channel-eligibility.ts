import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type { HomeEnvironment } from '@gyblos/config/home';
import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
  type BatchPoolPaths,
} from '@gyblos/config/home-payments';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { bounded } from '@gyblos/node/buyer-operation';
import { desktopOpening } from '@gyblos/node/desktop-opening';
import {
  remainingDepositAuthority,
  replacementNeedsConsent,
  type BuyerSessionPolicy,
} from '@gyblos/node/session-policy';
import {
  BATCH_CHANNEL_STATUS,
  batchSessionObserver,
  inspectBatchPool,
  inspectBatchSession,
  poolFundingPending,
  type BatchStoredSession,
} from '@gyblos/payments-upto/batch-session';
import { canonicalJson } from '@gyblos/protocol';
import type {
  PaidChannelBlocker,
  PaidChannelEligibility,
} from '@gyblos/protocol/buyer-api';
import { BUYER_KEY_CODES } from '@gyblos/protocol/buyer-api-keys';
import {
  SESSION_CODES,
  SESSION_STATES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

export type ObserveChannel = (
  paths: BatchPoolPaths['legacy'],
  terms: PaymentSessionTerms,
  channelId: string,
  signal: AbortSignal,
) => Promise<
  | typeof SESSION_STATES.OPEN
  | typeof SESSION_STATES.CLOSED
  | typeof BATCH_CHANNEL_STATUS.ADVANCED
>;
export function observeChannelAt(rpcUrl: string): ObserveChannel {
  const observers = new Map<string, ReturnType<typeof batchSessionObserver>>();
  return (paths, terms, channelId, signal) => {
    const key = [paths.state, channelId, canonicalJson(terms)].join('\0');
    let observer = observers.get(key);
    if (!observer) {
      if (observers.size >= BATCH_SESSION_DEFAULTS.maxSessions) {
        const oldest = observers.keys().next();
        if (!oldest.done) observers.delete(oldest.value);
      }
      observer = batchSessionObserver({ paths, terms, rpcUrl });
      observers.set(key, observer);
    }
    return observer.status(channelId, signal);
  };
}
export async function sellerReplacementAuthorized(
  paidAuto: boolean,
  delegated: boolean,
  intent: string | undefined,
  armed = (id: string) => desktopOpening(process.env).armed(id),
) {
  if (delegated) return false;
  return intent ? armed(intent) : paidAuto;
}
export async function replacementConfirmedFor(
  confirmed: boolean,
  delegated: boolean,
  intent: string | undefined,
  nodeId: string,
  storedSeller: () => Promise<string | undefined>,
  armed = (id: string) => desktopOpening(process.env).armed(id),
) {
  if (!confirmed || delegated || !intent) return false;
  return (await storedSeller()) === nodeId && armed(intent);
}
interface Selection {
  payer: string;
  network: string;
  mint: string;
  nodeId: string;
  owner: string;
  maxAtomic?: string;
  requestId?: string;
  replacementAuthorized?: boolean;
  replacementConfirmed?: boolean;
  renewalPolicy?: Pick<
    BuyerSessionPolicy,
    | 'depositAtomic'
    | 'renewalBudgetAtomic'
    | 'fundedChannelId'
    | 'automaticChannels'
    | 'whenExhausted'
  >;
  pinnedNodeId?: string;
  credentialBlocked?: boolean;
  activeRequest?(id: string, sellerNodeId: string): boolean;
}
function unavailable(
  blocker: PaidChannelBlocker | null,
): PaidChannelEligibility {
  return { blocker, channelRemainingAtomic: null };
}
function retiredSeller(stored: BatchStoredSession | undefined, nodeId: string) {
  return stored?.retiredSellerNodeIds?.includes(nodeId) === true;
}
function missingChannel(
  selection: Selection,
  stored: BatchStoredSession | undefined,
  others: Awaited<ReturnType<typeof inspectBatchPool>>,
) {
  if (retiredSeller(others.find((row) => row.legacy)?.stored, selection.nodeId))
    return unavailable(SESSION_CODES.CLOSED);
  if (
    stored?.terms.sellerNodeId !== selection.nodeId &&
    retiredSeller(stored, selection.nodeId)
  )
    return unavailable(SESSION_CODES.CLOSED);
  const staged =
    stored?.priorSpentAtomic !== undefined &&
    !!selection.renewalPolicy &&
    replacementNeedsConsent(selection.renewalPolicy) &&
    !selection.replacementConfirmed;
  return unavailable(
    selection.renewalPolicy?.fundedChannelId ||
      selection.renewalPolicy?.automaticChannels === false ||
      staged
      ? SESSION_CODES.REPLACEMENT_REQUIRED
      : null,
  );
}
function switchingChannel(stored: BatchStoredSession, selection: Selection) {
  if (retiredSeller(stored, selection.nodeId))
    return unavailable(SESSION_CODES.CLOSED);
  return unavailable(
    selection.replacementAuthorized ? null : SESSION_CODES.REPLACEMENT_REQUIRED,
  );
}
function outsideFundedChannel(
  stored: BatchStoredSession,
  selection: Selection,
): PaidChannelEligibility | undefined {
  const funded = selection.renewalPolicy?.fundedChannelId;
  if (
    !funded ||
    (stored.terms.sellerNodeId === selection.nodeId &&
      stored.snapshot.channelId === funded)
  )
    return undefined;
  return unavailable(
    stored.openingPending
      ? SESSION_CODES.STATUS_UNKNOWN
      : SESSION_CODES.REPLACEMENT_REQUIRED,
  );
}
function blocksPoolRequest(
  row: Awaited<ReturnType<typeof inspectBatchPool>>[number],
  selection: Selection,
) {
  if (!poolFundingPending(row)) return false;
  return (
    !row.requestId ||
    !selection.activeRequest?.(row.requestId, row.terms.sellerNodeId) ||
    (row.terms.sellerNodeId === selection.nodeId &&
      row.requestId !== selection.requestId)
  );
}
function remainingChannel(
  terms: PaymentSessionTerms,
  snapshot: import('@gyblos/protocol/payment-session').SessionSnapshot,
  maxAtomic?: string,
): PaidChannelEligibility {
  const remaining =
    BigInt(terms.depositAtomic) -
    BigInt(snapshot.cumulativeAtomic) -
    BigInt(snapshot.reservedAtomic);
  if (remaining < 0n) return unavailable(SESSION_CODES.STATUS_UNKNOWN);
  return {
    blocker:
      maxAtomic && remaining < BigInt(maxAtomic)
        ? SESSION_CODES.REPLACEMENT_REQUIRED
        : null,
    channelRemainingAtomic: String(remaining),
    channelId: snapshot.channelId ?? undefined,
  };
}
function selectedChannel(
  stored: BatchStoredSession,
  selection: Selection,
): PaidChannelEligibility {
  const { terms, snapshot } = stored;
  const result = remainingChannel(terms, snapshot, selection.maxAtomic);
  if (
    retiredSeller(stored, selection.nodeId) &&
    result.blocker === SESSION_CODES.REPLACEMENT_REQUIRED
  )
    return unavailable(SESSION_CODES.CLOSED);
  if (
    result.blocker === SESSION_CODES.REPLACEMENT_REQUIRED &&
    selection.renewalPolicy &&
    (selection.renewalPolicy.whenExhausted === CHANNEL_WHEN_EXHAUSTED.ASK ||
      selection.renewalPolicy.renewalBudgetAtomic) &&
    !stored.openingPending &&
    snapshot.state === SESSION_STATES.OPEN &&
    snapshot.reservedAtomic === '0'
  ) {
    const deposit = remainingDepositAuthority(
      selection.renewalPolicy,
      stored.priorSpentAtomic,
      snapshot.cumulativeAtomic,
    );
    const usable =
      !stored.renewalLimitReached &&
      deposit >= BigInt(BATCH_SESSION_DEFAULTS.minDepositAtomic);
    if (!usable) return unavailable(SESSION_CODES.LIMIT);
    if (
      replacementNeedsConsent(selection.renewalPolicy) &&
      !selection.replacementConfirmed
    )
      return { ...result, blocker: SESSION_CODES.REPLACEMENT_REQUIRED };
    return {
      ...result,
      blocker: null,
      renewalDepositAtomic: String(deposit),
    };
  }
  return result;
}
function settledReplacement(
  stored: BatchStoredSession,
  policy: NonNullable<Selection['renewalPolicy']>,
  replacementConfirmed = false,
): PaidChannelEligibility {
  const deposit = remainingDepositAuthority(
    policy,
    stored.priorSpentAtomic,
    stored.snapshot.cumulativeAtomic,
  );
  if (retiredSeller(stored, stored.terms.sellerNodeId))
    return unavailable(SESSION_CODES.CLOSED);
  const continuing =
    policy.whenExhausted === CHANNEL_WHEN_EXHAUSTED.ASK ||
    policy.renewalBudgetAtomic !== undefined;
  if (
    stored.renewalLimitReached ||
    (continuing && deposit < BigInt(BATCH_SESSION_DEFAULTS.minDepositAtomic))
  )
    return unavailable(SESSION_CODES.LIMIT);
  if (
    !stored.snapshot.channelId ||
    deposit < BigInt(BATCH_SESSION_DEFAULTS.minDepositAtomic) ||
    (replacementNeedsConsent(policy) && !replacementConfirmed)
  )
    return unavailable(SESSION_CODES.REPLACEMENT_REQUIRED);
  return {
    blocker: null,
    channelRemainingAtomic: '0',
    channelId: stored.snapshot.channelId,
    renewalDepositAtomic: String(deposit),
  };
}
function unopened(
  current: Exclude<
    Awaited<ReturnType<ObserveChannel>>,
    typeof SESSION_STATES.OPEN
  >,
  stored: BatchStoredSession,
  selection: Selection,
  switching: boolean,
  entries: readonly unknown[],
): PaidChannelEligibility {
  if (
    current === SESSION_STATES.CLOSED ||
    entries.length ||
    retiredSeller(stored, selection.nodeId)
  )
    return unavailable(SESSION_CODES.CLOSED);
  if (selection.renewalPolicy?.fundedChannelId)
    return unavailable(SESSION_CODES.REPLACEMENT_REQUIRED);
  if (switching) return unavailable(null);
  return selection.renewalPolicy
    ? settledReplacement(
        stored,
        selection.renewalPolicy,
        selection.replacementConfirmed === true,
      )
    : unavailable(SESSION_CODES.REPLACEMENT_REQUIRED);
}
export async function paidChannelEligibility(
  environment: HomeEnvironment,
  selection: Selection,
  now: () => number,
  observe: ObserveChannel,
  signal: AbortSignal,
): Promise<PaidChannelEligibility> {
  if (selection.credentialBlocked) return unavailable(BUYER_KEY_CODES.REVIEW);
  if (selection.pinnedNodeId && selection.pinnedNodeId !== selection.nodeId)
    return unavailable(SESSION_CODES.BINDING);
  const pool = batchPoolPathsIn(environment);
  try {
    const entries = await bounded(
      inspectBatchPool(pool, { includeLegacy: true }),
      signal,
    );
    if (entries.some((row) => blocksPoolRequest(row, selection)))
      return unavailable(SESSION_CODES.STATUS_UNKNOWN);
    const matching = entries.find(
      (entry) => entry.terms.sellerNodeId === selection.nodeId,
    );
    const paths =
      matching && !matching.legacy
        ? batchPoolChannelPaths(pool, selection.nodeId)
        : pool.legacy;
    const stored = entries.length
      ? matching?.stored
      : await bounded(inspectBatchSession(paths), signal);
    if (stored?.openingReturned)
      return unavailable(SESSION_CODES.OPENING_RETURNED);
    if (!stored || stored.empty || stored.notCreated)
      return missingChannel(selection, stored, matching ? [] : entries);
    const { terms, snapshot } = stored;
    if (
      terms.network !== selection.network ||
      terms.buyer !== selection.payer ||
      terms.mint !== selection.mint
    )
      return unavailable(SESSION_CODES.BINDING);
    const switching = terms.sellerNodeId !== selection.nodeId;
    if (!switching && terms.owner !== selection.owner)
      return unavailable(SESSION_CODES.BINDING);
    if (
      !switching &&
      stored.settledPartial &&
      selection.renewalPolicy &&
      (selection.renewalPolicy.whenExhausted === CHANNEL_WHEN_EXHAUSTED.ASK ||
        selection.renewalPolicy.renewalBudgetAtomic !== undefined)
    )
      return settledReplacement(
        stored,
        selection.renewalPolicy,
        selection.replacementConfirmed === true,
      );
    if (stored.pending || stored.recoverable)
      return unavailable(SESSION_CODES.STATUS_UNKNOWN);
    if (snapshot.state === SESSION_STATES.CLOSED)
      return unavailable(
        stored.archivedProof
          ? SESSION_CODES.CLOSED
          : SESSION_CODES.STATUS_UNKNOWN,
      );
    if (now() >= terms.expiresAt) return unavailable(SESSION_CODES.EXPIRED);
    if (!snapshot.channelId || (stored.openingPending && switching))
      return unavailable(SESSION_CODES.STATUS_UNKNOWN);
    const pinned = outsideFundedChannel(stored, selection);
    if (pinned) return pinned;
    const current = await bounded(
      observe(paths, terms, snapshot.channelId, signal),
      signal,
    );
    if (current !== SESSION_STATES.OPEN)
      return unopened(current, stored, selection, switching, entries);
    if (now() >= terms.expiresAt) return unavailable(SESSION_CODES.EXPIRED);
    if (switching) return switchingChannel(stored, selection);
    return selectedChannel(stored, selection);
  } catch {
    return unavailable(SESSION_CODES.STATUS_UNKNOWN);
  }
}
