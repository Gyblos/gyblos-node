// One bounded private session journal under an exclusive process lock; failed persistence poisons the handle.
// Financial operations and SDK checkpoints use separate queues so nested SDK writes cannot deadlock.
import { isDeepStrictEqual } from 'node:util';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { canonicalJson } from '@gyblos/protocol';
import {
  PaymentSessionError,
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type SessionRequest,
  type SessionSnapshot,
} from '@gyblos/protocol/payment-session';
import type { SessionBlockIntent } from '@gyblos/protocol/session-blocks';
import {
  acquireProcessLock,
  ensurePrivatePaymentPaths,
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { blockViews } from './batch-block-operations';
import { parseRecord } from './batch-session-checks';
import { sameHold, snapshot, UNCHANGED } from './batch-session-common';
import { confirmedDeposit } from './batch-session-deposit';
import {
  isRecoverableGeneration,
  retiredBatchGeneration,
} from './batch-session-history';
import { withBatchState } from './batch-session-io';
import { preparePublication, readJournal } from './batch-session-journal';
import { serializeJournal } from './batch-session-questions';
import { reservationQueue } from './batch-session-reservations';
import { projectRecord } from './batch-session-state';
import type { BatchCommonOptions, BatchRecord } from './batch-session-types';
import { BATCH_BUYER_CHECKPOINTS } from './constants';

async function initialRecords(
  options: BatchCommonOptions,
  initial: BatchRecord,
  requireExisting: boolean,
  generationChannelId: string | undefined,
) {
  const text = await withBatchState(options.paths, () =>
    readPrivateFile(options.paths.state, BATCH_SESSION_DEFAULTS.stateBytes),
  );
  if (
    (requireExisting || generationChannelId !== undefined) &&
    text === undefined
  )
    sessionFail(SESSION_CODES.UNAVAILABLE);
  if (text === undefined) return { current: initial, envelope: undefined };
  if (generationChannelId === undefined)
    return {
      current: parseRecord(readJournal(text), options.terms),
      envelope: undefined,
    };
  const envelope = projectRecord(readJournal(text));
  const current = retiredBatchGeneration(envelope, generationChannelId);
  if (canonicalJson(current.terms) !== canonicalJson(options.terms))
    sessionFail(SESSION_CODES.BINDING);
  return { current, envelope };
}

function writingEnvelope(
  envelope: BatchRecord | undefined,
  next: BatchRecord,
  generationChannelId: string,
  retire: boolean,
) {
  if (!envelope) sessionFail(SESSION_CODES.UNAVAILABLE);
  const root = structuredClone(envelope);
  const index =
    root.history?.findIndex(
      (entry) =>
        isRecoverableGeneration(entry) &&
        entry.channelId === generationChannelId,
    ) ?? -1;
  if (index < 0 || !root.history) sessionFail(SESSION_CODES.BINDING);
  const retired = retire || root.history[index]!.retired === true;
  root.history[index] = {
    ...next,
    version: root.history[index]!.version,
    ...(retired && { retired: true as const }),
  };
  return parseRecord(root, envelope.terms);
}

function publishRecord(
  paths: BatchCommonOptions['paths'],
  record: BatchRecord,
) {
  return withBatchState(paths, () =>
    writePrivateFile(
      paths.state,
      preparePublication(record, serializeJournal(record)),
      BATCH_SESSION_DEFAULTS.stateBytes,
    ),
  );
}

function draftForValidation(draft: BatchRecord) {
  const { requests, blocks, ...rest } = draft;
  return {
    ...structuredClone(rest),
    requests,
    ...(Object.hasOwn(draft, 'blocks') && { blocks }),
  };
}

function storeViews(read: () => BatchRecord) {
  const summaries = new WeakMap<BatchRecord, SessionSnapshot>();
  return {
    ...blockViews(read),
    read: () => structuredClone(read()),
    snapshot() {
      const current = read();
      let summary = summaries.get(current);
      if (!summary) {
        summary = snapshot(current);
        summaries.set(current, summary);
      }
      return { ...summary };
    },
    acceptedBill(id: string) {
      const row = read().requests[id];
      return row?.accepted && row.bill ? { ...row.bill } : undefined;
    },
    usesBlocks: () => read().blocks !== undefined,
    openingSent: () => read().pending[BATCH_BUYER_CHECKPOINTS.OPENING_SENT],
    openWindow(sellerPayload?: string) {
      const state = read();
      if (
        !state.maxInFlight ||
        !state.opening ||
        state.state !== SESSION_STATES.OPEN
      )
        return false;
      if (state.blocks) return true;
      return (
        sellerPayload !== undefined &&
        !state.folded &&
        !state.releasedRequests &&
        !Object.keys(state.requests).length &&
        sellerPayload === JSON.stringify(state.opening)
      );
    },
    releasedBlock(id: string) {
      const state = read();
      if (!state.blocks) return false;
      return (
        Object.hasOwn(state.releasedRequests ?? {}, id) ||
        (state.requests[id]?.accepted === true && !!state.blocks[id]?.accepted)
      );
    },
    declinedRelease(channel: string, request: SessionRequest) {
      const state = read();
      if (
        state.state !== SESSION_STATES.OPEN ||
        state.channelId !== channel ||
        !request
      )
        return false;
      const id = request.requestId;
      return sameHold(state, request, state.blocks?.[id]?.questionDigest)
        ? { release: id }
        : false;
    },
    prefixRelease(prefix: SessionBlockIntent) {
      const state = read();
      const id = prefix?.bill?.requestId;
      const block = state.blocks?.[id];
      return block?.accepted &&
        !block.pending &&
        !block.accepted.terminal &&
        !state.requests[id]?.accepted &&
        isDeepStrictEqual(block.accepted, prefix)
        ? { release: id }
        : false;
    },
    depositAtomic: () => confirmedDeposit(read()),
  };
}

type Change = (state: BatchRecord) => void | typeof UNCHANGED;
type Changes = (apply: (change: Change, requestId?: string) => void) => void;

function freezeRow(row: unknown) {
  if (row && typeof row === 'object' && !Object.isFrozen(row)) {
    for (const field of Object.values(row)) freezeRow(field);
    Object.freeze(row);
  }
}

function blockDraft(current: BatchRecord, id: string) {
  const { requests, blocks, ...rest } = current;
  if (!current.maxInFlight || !blocks || !requests[id] || !blocks[id])
    return structuredClone(current);
  const rows = { ...requests };
  const progress = { ...blocks };
  for (const key of Object.keys(rows)) {
    if (key === id) continue;
    freezeRow(rows[key]);
    freezeRow(progress[key]);
  }
  rows[id] = structuredClone(requests[id]);
  progress[id] = structuredClone(blocks[id]);
  return { ...structuredClone(rest), requests: rows, blocks: progress };
}

function applyChanges(
  current: BatchRecord,
  terms: BatchCommonOptions['terms'],
  work: Changes,
) {
  let next = current;
  work((change, id) => {
    const draft = id ? blockDraft(next, id) : structuredClone(next);
    if (change(draft) !== UNCHANGED)
      next = parseRecord(
        draftForValidation(draft),
        terms,
        id ? next : undefined,
      );
  });
  return next;
}

export async function openBatchStore(
  options: BatchCommonOptions,
  initial: BatchRecord,
  requireExisting = false,
  generationChannelId?: string,
) {
  await ensurePrivatePaymentPaths(options.paths);
  const lock = await acquireProcessLock(options.paths.lock);
  let poisoned = false;
  let disposed = false;
  let current: BatchRecord;
  let envelope: BatchRecord | undefined;
  try {
    ({ current, envelope } = await initialRecords(
      options,
      initial,
      requireExisting,
      generationChannelId,
    ));
    if (current.maxInFlight !== initial.maxInFlight)
      sessionFail(SESSION_CODES.BINDING);
  } catch {
    await lock.release();
    return sessionFail(SESSION_CODES.UNAVAILABLE);
  }
  async function verifyWritable() {
    if (disposed || poisoned) sessionFail(SESSION_CODES.UNAVAILABLE);
    await lock.verify();
    if (disposed || poisoned) sessionFail(SESSION_CODES.UNAVAILABLE);
  }
  let queue = Promise.resolve();
  function commitHolds(work: Changes, retire = false): Promise<void> {
    const writing = queue.then(async () => {
      await verifyWritable();
      if (retire && generationChannelId === undefined)
        sessionFail(SESSION_CODES.BINDING);
      const next = applyChanges(current, options.terms, work);
      if (next === current) return;
      const writingRecord =
        generationChannelId === undefined
          ? next
          : writingEnvelope(envelope, next, generationChannelId, retire);
      try {
        await publishRecord(options.paths, writingRecord);
        if (generationChannelId !== undefined) {
          envelope = writingRecord;
          current = retiredBatchGeneration(writingRecord, generationChannelId);
        } else current = next;
      } catch (error) {
        // A full file queue refuses before I/O; it is not an uncertain publication.
        if (
          error instanceof PaymentSessionError &&
          error.code === SESSION_CODES.BUSY
        )
          throw error;
        poisoned = true;
        sessionFail(SESSION_CODES.UNAVAILABLE);
      }
    });
    queue = writing.catch(() => {});
    return writing;
  }
  function update(change: Change, retire = false) {
    return commitHolds((apply) => apply(change), retire);
  }
  return {
    ...storeViews(() => current),
    awaited: () => options.awaited?.(),
    update,
    updateBlock: (id: string, change: Change) =>
      commitHolds((apply) => apply(change, id)),
    commitHolds,
    verifyWritable,
    async dispose() {
      await queue;
      disposed = true;
      await lock.release();
    },
    pending: pendingStore(update, () => current),
  };
}
export type BatchStore = Awaited<ReturnType<typeof openBatchStore>>;
export function serial(blockWindow = 1) {
  let queue = Promise.resolve();
  const ordinary = {
    queued: 0,
    limit: BATCH_SESSION_DEFAULTS.maxPendingOperations,
  };
  const reservations =
    blockWindow > ordinary.limit ? { queued: 0, limit: blockWindow } : ordinary;
  const releases = new Set<string>();
  const control = { queued: 0, limit: blockWindow };
  const batches = reservationQueue(enqueue, reservations);
  function enqueue<T>(
    run: () => Promise<T>,
    window: boolean | { release: string } = false,
  ): Promise<T> {
    batches.seal();
    const release =
      typeof window === 'object' &&
      blockWindow > ordinary.limit &&
      !releases.has(window.release)
        ? window.release
        : undefined;
    const budget = release
      ? control
      : window === true
        ? reservations
        : ordinary;
    if (budget.queued >= budget.limit)
      return Promise.reject(new PaymentSessionError(SESSION_CODES.BUSY));
    if (release) releases.add(release);
    budget.queued++;
    const task = queue
      .then(run)
      .catch((error: unknown) => {
        if (error instanceof PaymentSessionError) throw error;
        throw new PaymentSessionError(SESSION_CODES.UNAVAILABLE, {
          cause: error,
        });
      })
      .finally(() => {
        if (release) releases.delete(release);
        budget.queued--;
      });
    queue = task.then(
      () => {},
      () => {},
    );
    return task;
  }
  return Object.assign(enqueue, { reserve: batches.reserve });
}

function pendingStore(
  update: (change: (state: BatchRecord) => void) => Promise<void>,
  read: () => BatchRecord,
) {
  return {
    get: async (key: string) => read().pending[key],
    set: (key: string, value: string) =>
      update((state) => {
        state.pending[key] = value;
      }),
    delete: (key: string) =>
      update((state) => {
        delete state.pending[key];
      }),
    async setIfAbsent(key: string, value: string) {
      let inserted = false;
      await update((state) => {
        if (!Object.hasOwn(state.pending, key)) {
          state.pending[key] = value;
          inserted = true;
        }
      });
      return inserted;
    },
    async deleteIfEquals(key: string, value: string) {
      let removed = false;
      await update((state) => {
        if (state.pending[key] === value) {
          delete state.pending[key];
          removed = true;
        }
      });
      return removed;
    },
  };
}
