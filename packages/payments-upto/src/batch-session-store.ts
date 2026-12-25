// One bounded private session journal under an exclusive process lock; failed persistence poisons the handle.
// Financial operations and SDK checkpoints use separate queues so nested SDK writes cannot deadlock.
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { canonicalJson } from '@gyblos/protocol';
import {
  PaymentSessionError,
  SESSION_CODES,
  sessionFail,
} from '@gyblos/protocol/payment-session';
import {
  acquireProcessLock,
  ensurePrivatePaymentPaths,
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { parseRecord } from './batch-session-checks';
import {
  isRecoverableGeneration,
  retiredBatchGeneration,
} from './batch-session-history';
import { withBatchState } from './batch-session-io';
import { projectRecord } from './batch-session-state';
import type { BatchCommonOptions, BatchRecord } from './batch-session-types';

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
      current: parseRecord(JSON.parse(text), options.terms),
      envelope: undefined,
    };
  const envelope = projectRecord(JSON.parse(text));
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
  } catch {
    await lock.release();
    return sessionFail(SESSION_CODES.UNAVAILABLE);
  }
  let queue = Promise.resolve();
  function update(
    change: (state: BatchRecord) => void,
    retire = false,
  ): Promise<void> {
    const writing = queue.then(async () => {
      if (disposed || poisoned) sessionFail(SESSION_CODES.UNAVAILABLE);
      if (retire && generationChannelId === undefined)
        sessionFail(SESSION_CODES.BINDING);
      await lock.verify();
      const draft = structuredClone(current);
      change(draft);
      const next = parseRecord(structuredClone(draft), options.terms);
      let writingRecord = next;
      if (generationChannelId !== undefined)
        writingRecord = writingEnvelope(
          envelope,
          next,
          generationChannelId,
          retire,
        );
      try {
        await withBatchState(options.paths, () =>
          writePrivateFile(
            options.paths.state,
            JSON.stringify(writingRecord),
            BATCH_SESSION_DEFAULTS.stateBytes,
          ),
        );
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
  return {
    read: () => structuredClone(current),
    awaited: () => options.awaited?.(),
    update,
    async dispose() {
      await queue;
      disposed = true;
      await lock.release();
    },
    pending: pendingStore(update, () => current),
  };
}
export type BatchStore = Awaited<ReturnType<typeof openBatchStore>>;
export function serial() {
  let queue = Promise.resolve();
  let queued = 0;
  return <T>(run: () => Promise<T>): Promise<T> => {
    if (queued >= BATCH_SESSION_DEFAULTS.maxPendingOperations)
      return Promise.reject(new PaymentSessionError(SESSION_CODES.BUSY));
    queued++;
    const task = queue
      .then(run)
      .catch((error: unknown) => {
        if (error instanceof PaymentSessionError) throw error;
        throw new PaymentSessionError(SESSION_CODES.UNAVAILABLE, {
          cause: error,
        });
      })
      .finally(() => {
        queued--;
      });
    queue = task.then(
      () => {},
      () => {},
    );
    return task;
  };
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
