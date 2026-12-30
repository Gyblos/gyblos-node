// Rotates only a definitively closed financial generation under the existing private journal lock.
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { canonicalJson } from '@gyblos/protocol';
import {
  PAYMENT_SESSION,
  PaymentSessionError,
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type PaymentSessionTerms,
  type SessionSettlement,
} from '@gyblos/protocol/payment-session';
import {
  acquireProcessLock,
  ensurePrivatePaymentPaths,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { absentSinceSlot, batchOpeningAbsent } from './batch-opening-proof';
import {
  closedCompacted,
  olderAbsences,
  renewalFull,
} from './batch-session-archive';
import { parseRecord, termsFor } from './batch-session-checks';
import { initialRecord } from './batch-session-common';
import { retirableGeneration, sameBatchParties } from './batch-session-history';
import { withBatchState } from './batch-session-io';
import { emptyPreparation } from './batch-session-opening-release';
import { serializeJournal } from './batch-session-questions';
import { readBatchRecord } from './batch-session-state';
import type {
  AwaitedQuestions,
  BatchGeneration,
  BatchPaths,
  BatchRecord,
} from './batch-session-types';
import {
  BATCH_BLOCK_STATE,
  BATCH_BUYER_CHECKPOINTS,
  BATCH_RENEWAL_STATE,
} from './constants';

export interface BatchRenewalOptions {
  paths: BatchPaths;
  expectedChannelId: string;
  terms: PaymentSessionTerms;
  now: () => number;
  awaited?: AwaitedQuestions;
  observe(channelId: string): Promise<SessionSettlement | undefined>;
  channelExists?(channelId: string, minSlot: bigint): Promise<boolean>;
  retire?: boolean;
  pooled?: boolean;
  maxInFlight?: number;
}

export async function renewBatchSession(
  options: BatchRenewalOptions,
): Promise<void> {
  const terms = termsFor(options.terms);
  await ensurePrivatePaymentPaths(options.paths);
  const lock = await acquireProcessLock(options.paths.lock);
  try {
    const previous = await readBatchRecord(options.paths);
    if (!previous) return sessionFail(SESSION_CODES.UNAVAILABLE);
    const unsigned = unsignedPreparation(previous, options.now());
    const same = canonicalJson(previous.terms) === canonicalJson(terms);
    const retried =
      same &&
      (previous.history?.at(-1)?.channelId === options.expectedChannelId ||
        (unsigned && options.expectedChannelId === ''));
    if (retried) {
      if (
        options.maxInFlight !== undefined &&
        options.maxInFlight !== (previous.maxInFlight ?? 1)
      )
        return sessionFail(SESSION_CODES.BINDING);
      return;
    }
    const retiring = retiringGeneration(previous, terms, unsigned, options);
    if (
      previous.channelId !== options.expectedChannelId ||
      !sameBatchParties(previous.terms, terms)
    )
      return sessionFail(SESSION_CODES.BINDING);
    const absent = options.pooled === true && !!batchOpeningAbsent(previous);
    const exempt = unsigned || absent || retiring;
    if (
      !exempt &&
      (previous.state !== SESSION_STATES.CLOSED || !previous.settlement)
    )
      return sessionFail(SESSION_CODES.UNVERIFIED);
    if (
      terms.expiresAt <= previous.terms.expiresAt ||
      terms.expiresAt <= options.now()
    )
      return sessionFail(SESSION_CODES.LIMIT);
    const kept = unsigned ? previous : await withRoom(previous, options);
    const observed = exempt
      ? undefined
      : await options.observe(previous.channelId);
    if (!exempt && (!observed || !confirms(previous.settlement, observed)))
      return sessionFail(SESSION_CODES.UNVERIFIED);
    const serialized = preparedGeneration(
      kept,
      terms,
      options.now(),
      unsigned,
      retiring,
      options.maxInFlight,
    );
    await lock.verify();
    await withBatchState(options.paths, () =>
      writePrivateFile(
        options.paths.state,
        serialized,
        BATCH_SESSION_DEFAULTS.stateBytes,
      ),
    );
  } catch (error) {
    if (error instanceof PaymentSessionError) throw error;
    return sessionFail(SESSION_CODES.UNAVAILABLE);
  } finally {
    await lock.release();
  }
}

function confirms(stored: SessionSettlement | null, seen: SessionSettlement) {
  return (
    stored?.channelId === seen.channelId &&
    (stored.refundedAtomic === null ||
      seen.refundedAtomic === null ||
      (stored.chargedAtomic === seen.chargedAtomic &&
        stored.refundedAtomic === seen.refundedAtomic))
  );
}

async function withRoom(
  previous: BatchRecord,
  { awaited, channelExists }: BatchRenewalOptions,
) {
  if (!renewalFull(previous)) return previous;
  const missing = new Set<string>();
  let kept = closedCompacted(previous, awaited?.());
  for (const entry of channelExists ? olderAbsences(previous) : []) {
    if (!renewalFull(kept)) break;
    if (await channelExists?.(entry.channelId, absentSinceSlot(entry)))
      continue;
    missing.add(entry.channelId);
    kept = closedCompacted(previous, awaited?.(), missing);
  }
  return renewalFull(kept) ? sessionFail(SESSION_CODES.LIMIT) : kept;
}

function preparedGeneration(
  previous: BatchRecord,
  terms: PaymentSessionTerms,
  now: number,
  unsigned: boolean,
  retiring: boolean,
  maxInFlight?: number,
) {
  const { history, archive, ...current } = previous;
  const { [BATCH_BUYER_CHECKPOINTS.CLOSED_BY_OWNER]: _owner, ...pending } =
    current.pending;
  const archived: BatchGeneration = {
    ...current,
    pending,
    ...(retiring && { retired: true as const }),
    version: current.blocks
      ? BATCH_BLOCK_STATE.version
      : PAYMENT_SESSION.version,
  };
  const initial = initialRecord(
    terms,
    now,
    maxInFlight ?? previous.maxInFlight,
  );
  const next = parseRecord(
    unsigned
      ? {
          ...initial,
          version: previous.version,
          ...(history && { history }),
          ...(archive && { archive }),
        }
      : {
          ...initial,
          version: BATCH_RENEWAL_STATE.version,
          history: [...(history ?? []), archived],
          ...(archive && { archive }),
        },
    terms,
  );
  const serialized = serializeJournal(next);
  if (Buffer.byteLength(serialized) > BATCH_SESSION_DEFAULTS.stateBytes)
    return sessionFail(SESSION_CODES.LIMIT);
  return serialized;
}

function unsignedPreparation(record: BatchRecord, now: number) {
  return (
    emptyPreparation(record) &&
    record.blocks === undefined &&
    (now >= record.terms.expiresAt ||
      (record.hints === null &&
        record.salt === '0' &&
        Object.keys(record.pending).length === 0))
  );
}

function retiringGeneration(
  previous: BatchRecord,
  terms: PaymentSessionTerms,
  unsigned: boolean,
  options: BatchRenewalOptions,
) {
  if (retiredSeller(previous, terms, unsigned))
    return sessionFail(SESSION_CODES.LIMIT);
  return options.retire === true && retirableGeneration(previous);
}

function retiredSeller(
  previous: BatchRecord,
  terms: PaymentSessionTerms,
  unsigned: boolean,
) {
  const same = previous.terms.sellerNodeId === terms.sellerNodeId;
  return (
    previous.history?.some(
      (entry) =>
        entry.retired && entry.terms.sellerNodeId === terms.sellerNodeId,
    ) === true && !((unsigned || !!batchOpeningAbsent(previous)) && same)
  );
}
