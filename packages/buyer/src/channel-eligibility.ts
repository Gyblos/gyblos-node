import { setTimeout as delay } from 'node:timers/promises';

import type { HomeEnvironment } from '@gyblos/config/home';
import {
  batchPoolPathsIn,
  type BatchPoolPaths,
} from '@gyblos/config/home-payments';
import { endedChannel } from '@gyblos/node/buyer-pool-return';
import { desktopOpening } from '@gyblos/node/desktop-opening';
import { bounded } from '@gyblos/node/operation';
import {
  opensNoChannel,
  replacementConfigured,
  replacementNeedsConsent,
  type BuyerSessionPolicy,
} from '@gyblos/node/session-policy';
import {
  entryDeposit,
  inspectBatchPool,
  poolRenewalFits,
  type BatchPoolEntry,
  type BatchStoredSession,
} from '@gyblos/payments-upto/batch-session';
import type { PaidChannelEligibility } from '@gyblos/protocol/buyer-api';
import { BUYER_KEY_CODES } from '@gyblos/protocol/buyer-api-keys';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import {
  closedChannel,
  closedWithoutProof,
  unavailable,
  type ClosedSelection,
} from './channel-closed';
import {
  blocksPoolRequest,
  joinsHere,
  opensHere,
  type PoolRequestSelection,
} from './channel-pool-request';
import { priorChannel, readChannelRow } from './channel-reconcile-journal';
import type { ObserveChannel } from './channel-reconcile-observer';
import { BUYER_CHANNEL_OBSERVATION } from './constants';

const WINDOW_ADMISSION_READS = 25;
const WINDOW_ADMISSION_DELAY_MS = 10;

export async function sellerReplacementAuthorized(
  paidAuto: boolean,
  delegated: boolean,
  intent: string | undefined,
  armed = (id: string) => desktopOpening(process.env).armed(id),
) {
  if (delegated) return false;
  return intent ? armed(intent) : paidAuto;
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
interface Selection extends PoolRequestSelection, ClosedSelection {
  payer: string;
  network: string;
  mint: string;
  owner: string;
  maxAtomic?: string;
  pinnedNodeId?: string;
  credentialBlocked?: boolean;
  retiredSellerIds?: ReadonlySet<string>;
  retiredChannel?(channelId: string): boolean;
  renewalFits?: boolean;
}
function retiredSeller(stored: BatchStoredSession | undefined, nodeId: string) {
  return stored?.retiredSellerNodeIds?.includes(nodeId) === true;
}
async function missingChannel(
  selection: Selection,
  stored: BatchStoredSession | undefined,
  others: BatchPoolEntry[],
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
function remainingChannel(
  stored: BatchStoredSession,
  maxAtomic?: string,
): PaidChannelEligibility {
  const { terms, snapshot } = stored;
  const remaining =
    BigInt(entryDeposit({ terms, stored })) -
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
  const { snapshot } = stored;
  const result = remainingChannel(stored, selection.maxAtomic);
  if (
    retiredSeller(stored, selection.nodeId) &&
    result.blocker === SESSION_CODES.REPLACEMENT_REQUIRED
  )
    return unavailable(SESSION_CODES.CLOSED);
  if (
    result.blocker === SESSION_CODES.REPLACEMENT_REQUIRED &&
    selection.renewalPolicy &&
    replacementConfigured(selection.renewalPolicy) &&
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
  const continuing = replacementConfigured(policy);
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
  closed: boolean,
  stored: BatchStoredSession,
  selection: Selection,
  switching: boolean,
): PaidChannelEligibility {
  if (closed || retiredSeller(stored, selection.nodeId))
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
async function readEligibility(
  environment: HomeEnvironment,
  selection: Selection,
  now: () => number,
  observe: ObserveChannel,
  signal: AbortSignal,
): Promise<PaidChannelEligibility> {
  const pool = batchPoolPathsIn(environment);
  const read = () => readChannelRow(pool, selection.nodeId, signal);
  const blocked = ({ entries }: Awaited<ReturnType<typeof read>>) =>
    entries.some((row) => blocksPoolRequest(row, selection));
  let row = await read();
  if (blocked(row)) row = await read();
  for (let turn = 0; turn < WINDOW_ADMISSION_READS && blocked(row); turn++) {
    const entry = row.matching;
    if (
      !entry?.stored?.blockWindow ||
      !entry.requestId ||
      entry.stored.snapshot.state !== SESSION_STATES.OPEN ||
      !selection.activeRequest?.(entry.requestId, selection.nodeId)
    )
      break;
    await delay(WINDOW_ADMISSION_DELAY_MS, undefined, { signal });
    row = await read();
  }
  const { entries, matching, stored } = row;
  if (blocked(row))
    return unavailable(
      retiredClosure(selection, stored)
        ? SESSION_CODES.CLOSED
        : SESSION_CODES.STATUS_UNKNOWN,
    );
  if (
    stored?.openingReturned &&
    (BigInt(matching?.refundedAtomic ?? '0') <
      BigInt(stored.terms.depositAtomic) ||
      selection.replacementAuthorized === false ||
      !selection.renewalPolicy ||
      replacementNeedsConsent(selection.renewalPolicy) ||
      opensNoChannel(selection.renewalPolicy))
  )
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
  return await eligibleStored(row, stored, selection, now, observe, signal);
}
export async function paidChannelEligibility(
  ...asked: Parameters<typeof readEligibility>
): Promise<PaidChannelEligibility> {
  const [, selection, , , signal] = asked;
  if (selection.credentialBlocked) return unavailable(BUYER_KEY_CODES.REVIEW);
  if (selection.pinnedNodeId && selection.pinnedNodeId !== selection.nodeId)
    return unavailable(SESSION_CODES.BINDING);
  for (const pause of [...BUYER_CHANNEL_OBSERVATION.retryMs, undefined])
    try {
      return await readEligibility(...asked);
    } catch {
      if (pause === undefined || signal.aborted) break;
      await delay(pause, undefined, { signal }).catch(() => undefined);
    }
  return unavailable(SESSION_CODES.STATUS_UNKNOWN);
}

async function eligibleStored(
  { pool, matching, paths }: Awaited<ReturnType<typeof readChannelRow>>,
  stored: BatchStoredSession,
  selection: Selection,
  now: () => number,
  observe: ObserveChannel,
  signal: AbortSignal,
) {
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
  if (opensHere(matching, selection))
    return snapshot.channelId ? remainingChannel(stored) : unavailable(null);
  const at = now();
  if (
    (stored.pending || stored.recoverable) &&
    !joinsHere(matching, selection) &&
    !closedWithoutProof(stored, matching, at)
  )
    return unavailable(SESSION_CODES.STATUS_UNKNOWN);
  if (
    snapshot.state === SESSION_STATES.CLOSED ||
    (endedChannel(matching, at) &&
      !selection.retiredChannel?.(snapshot.channelId))
  )
    return closedChannel(stored, matching, selection, at);
  if (!snapshot.channelId || (stored.openingPending && switching))
    return unavailable(SESSION_CODES.STATUS_UNKNOWN);
  if (
    switching &&
    selection.renewalPolicy &&
    opensNoChannel(selection.renewalPolicy)
  )
    return unavailable(SESSION_CODES.REPLACEMENT_REQUIRED);
  const expired = now() >= terms.expiresAt;
  if (selection.retiredChannel?.(snapshot.channelId))
    return unavailable(expired ? SESSION_CODES.EXPIRED : SESSION_CODES.CLOSED);
  if (stored.openingPending && snapshot.cumulativeAtomic === '0' && !expired)
    return selectedChannel(stored, selection);
  const current = await bounded(
    observe(paths, terms, snapshot.channelId, signal),
    signal,
  );
  const closed = current === SESSION_STATES.CLOSED;
  if (!closed && now() >= terms.expiresAt)
    return unavailable(SESSION_CODES.EXPIRED);
  if (current !== SESSION_STATES.OPEN)
    return unopened(
      closed,
      stored,
      { ...selection, renewalFits: await renewalFits(pool, selection) },
      switching,
    );
  if (switching) return switchingChannel(stored, selection);
  return selectedChannel(stored, {
    ...selection,
    renewalFits: await renewalFits(pool, selection),
  });
}
