import type { HomeEnvironment } from '@gyblos/config/home';
import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
  type BatchPoolPaths,
} from '@gyblos/config/home-payments';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { returnableSeller } from '@gyblos/node/buyer-pool-return';
import { desktopOpening } from '@gyblos/node/desktop-opening';
import { bounded } from '@gyblos/node/operation';
import {
  opensNoChannel,
  replacementNeedsConsent,
  type BuyerSessionPolicy,
} from '@gyblos/node/session-policy';
import {
  inspectBatchPool,
  inspectBatchSession,
  poolFundingPending,
  poolRenewalFits,
  type BatchStoredSession,
} from '@gyblos/payments-upto/batch-session';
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

import type { ObserveChannel, ReconcileOpening } from './channel-observer';

export async function sellerReplacementAuthorized(
  paidAuto: boolean,
  delegated: boolean,
  intent: string | undefined,
  armed = (id: string) => desktopOpening(process.env).armed(id),
) {
  if (delegated) return false;
  return intent ? armed(intent) : paidAuto;
}
async function priorChannel(pool: BatchPoolPaths, nodeId: string) {
  const prior = await inspectBatchSession(batchPoolChannelPaths(pool, nodeId));
  return prior?.snapshot.state === SESSION_STATES.CLOSED;
}
export async function poolChannelSeller(
  environment: HomeEnvironment,
  nodeId: string,
) {
  const pool = batchPoolPathsIn(environment);
  try {
    const entries = await inspectBatchPool(pool, { includeLegacy: true });
    return entries.some((entry) => entry.terms.sellerNodeId === nodeId) ||
      (await priorChannel(pool, nodeId))
      ? nodeId
      : undefined;
  } catch {
    return undefined;
  }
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
    | 'automaticChannels'
    | 'whenExhausted'
  >;
  pinnedNodeId?: string;
  credentialBlocked?: boolean;
  retiredSellerIds?: ReadonlySet<string>;
  activeRequest?(id: string, sellerNodeId: string): boolean;
  renewalFits?: boolean;
}
function unavailable(
  blocker: PaidChannelBlocker | null,
): PaidChannelEligibility {
  return { blocker, channelRemainingAtomic: null };
}
function retiredSeller(stored: BatchStoredSession | undefined, nodeId: string) {
  return stored?.retiredSellerNodeIds?.includes(nodeId) === true;
}
async function missingChannel(
  selection: Selection,
  stored: BatchStoredSession | undefined,
  others: Awaited<ReturnType<typeof inspectBatchPool>>,
  returning: () => Promise<boolean>,
) {
  if (retiredSeller(others.find((row) => row.legacy)?.stored, selection.nodeId))
    return unavailable(SESSION_CODES.CLOSED);
  if (
    stored?.terms.sellerNodeId !== selection.nodeId &&
    retiredSeller(stored, selection.nodeId)
  )
    return unavailable(SESSION_CODES.CLOSED);
  const staged =
    !!selection.renewalPolicy &&
    replacementNeedsConsent(selection.renewalPolicy) &&
    !selection.replacementConfirmed &&
    (stored?.priorSpentAtomic !== undefined || (await returning()));
  return unavailable(
    (selection.renewalPolicy && opensNoChannel(selection.renewalPolicy)) ||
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
function retiredClosure(
  selection: Selection,
  stored: BatchStoredSession | undefined,
) {
  if (!selection.retiredSellerIds?.has(selection.nodeId)) return false;
  const settled = stored?.snapshot.cumulativeAtomic;
  return settled === undefined || BigInt(settled) === 0n;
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
function settledLegacy(
  stored: BatchStoredSession,
  matching: Awaited<ReturnType<typeof inspectBatchPool>>[number] | undefined,
) {
  return stored.settled === true && matching?.legacy === true;
}
function closedChannel(
  stored: BatchStoredSession,
  matching: Awaited<ReturnType<typeof inspectBatchPool>>[number] | undefined,
  selection: Selection,
) {
  const policy = selection.renewalPolicy;
  if (!stored.archivedProof && !settledLegacy(stored, matching))
    return unavailable(SESSION_CODES.STATUS_UNKNOWN);
  if (!policy || opensNoChannel(policy) || !returnableSeller(matching))
    return unavailable(SESSION_CODES.CLOSED);
  return unavailable(
    replacementNeedsConsent(policy) && !selection.replacementConfirmed
      ? SESSION_CODES.REPLACEMENT_REQUIRED
      : null,
  );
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
    const deposit = selection.renewalPolicy.depositAtomic;
    if (stored.renewalLimitReached || selection.renewalFits === false)
      return unavailable(SESSION_CODES.LIMIT);
    if (
      replacementNeedsConsent(selection.renewalPolicy) &&
      !selection.replacementConfirmed
    )
      return { ...result, blocker: SESSION_CODES.REPLACEMENT_REQUIRED };
    return {
      ...result,
      blocker: null,
      renewalDepositAtomic: deposit,
    };
  }
  return result;
}
function settledReplacement(
  stored: BatchStoredSession,
  policy: NonNullable<Selection['renewalPolicy']>,
  replacementConfirmed = false,
  renewalFits = true,
): PaidChannelEligibility {
  if (retiredSeller(stored, stored.terms.sellerNodeId))
    return unavailable(SESSION_CODES.CLOSED);
  const continuing =
    policy.whenExhausted === CHANNEL_WHEN_EXHAUSTED.ASK ||
    policy.renewalBudgetAtomic !== undefined;
  if (stored.renewalLimitReached || (continuing && !renewalFits))
    return unavailable(SESSION_CODES.LIMIT);
  if (
    !stored.snapshot.channelId ||
    (replacementNeedsConsent(policy) && !replacementConfirmed)
  )
    return unavailable(SESSION_CODES.REPLACEMENT_REQUIRED);
  return {
    blocker: null,
    channelRemainingAtomic: '0',
    channelId: stored.snapshot.channelId,
    renewalDepositAtomic: policy.depositAtomic,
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
): PaidChannelEligibility {
  if (
    current === SESSION_STATES.CLOSED ||
    retiredSeller(stored, selection.nodeId)
  )
    return unavailable(SESSION_CODES.CLOSED);
  if (selection.renewalPolicy && opensNoChannel(selection.renewalPolicy))
    return unavailable(SESSION_CODES.REPLACEMENT_REQUIRED);
  if (switching) return unavailable(null);
  return selection.renewalPolicy
    ? settledReplacement(
        stored,
        selection.renewalPolicy,
        selection.replacementConfirmed === true,
        selection.renewalFits,
      )
    : unavailable(SESSION_CODES.REPLACEMENT_REQUIRED);
}
function renewalFits(pool: BatchPoolPaths, selection: Selection) {
  const policy = selection.renewalPolicy;
  if (!policy) return Promise.resolve(true);
  return poolRenewalFits(
    pool,
    selection.nodeId,
    policy.renewalBudgetAtomic,
    policy.depositAtomic,
  );
}
export async function paidChannelEligibility(
  environment: HomeEnvironment,
  selection: Selection,
  now: () => number,
  observe: ObserveChannel,
  signal: AbortSignal,
  reconcile?: ReconcileOpening,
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
    if (reconcile && (await reconcile(pool, entries, selection, signal)))
      return paidChannelEligibility(
        environment,
        selection,
        now,
        observe,
        signal,
      );
    if (entries.some((row) => blocksPoolRequest(row, selection)))
      return unavailable(
        retiredClosure(selection, stored)
          ? SESSION_CODES.CLOSED
          : SESSION_CODES.STATUS_UNKNOWN,
      );
    if (stored?.openingReturned)
      return unavailable(SESSION_CODES.OPENING_RETURNED);
    if (!stored || stored.empty || stored.notCreated)
      return missingChannel(
        selection,
        stored,
        matching ? [] : entries,
        async () =>
          !matching &&
          (await bounded(priorChannel(pool, selection.nodeId), signal)),
      );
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
        await renewalFits(pool, selection),
      );
    if (
      (stored.pending || stored.recoverable) &&
      !settledLegacy(stored, matching)
    )
      return unavailable(SESSION_CODES.STATUS_UNKNOWN);
    if (snapshot.state === SESSION_STATES.CLOSED)
      return closedChannel(stored, matching, selection);
    if (now() >= terms.expiresAt) return unavailable(SESSION_CODES.EXPIRED);
    if (!snapshot.channelId || (stored.openingPending && switching))
      return unavailable(SESSION_CODES.STATUS_UNKNOWN);
    if (
      switching &&
      selection.renewalPolicy &&
      opensNoChannel(selection.renewalPolicy)
    )
      return unavailable(SESSION_CODES.REPLACEMENT_REQUIRED);
    const current = await bounded(
      observe(paths, terms, snapshot.channelId, signal),
      signal,
    );
    if (current !== SESSION_STATES.OPEN)
      return unopened(
        current,
        stored,
        { ...selection, renewalFits: await renewalFits(pool, selection) },
        switching,
      );
    if (now() >= terms.expiresAt) return unavailable(SESSION_CODES.EXPIRED);
    if (switching) return switchingChannel(stored, selection);
    return selectedChannel(stored, {
      ...selection,
      renewalFits: await renewalFits(pool, selection),
    });
  } catch {
    return unavailable(SESSION_CODES.STATUS_UNKNOWN);
  }
}
