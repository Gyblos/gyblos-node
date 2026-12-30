import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type { SessionBlockSeller } from '@gyblos/protocol/session-blocks';

import { MAX_FIRST_PREFIXES_BEFORE_CONTINUATION } from './constants';

interface WriterTurn {
  previous?: Promise<void>;
  complete: Promise<void>;
  resolve: () => void;
  admissions: boolean;
  remaining: number;
  first: Array<() => void>;
  continuations: Array<() => void>;
  advanced: number;
}
const writers = new WeakMap<SessionBlockSeller, WriterTurn>();
interface CheckpointSlots {
  active: number;
  waiting: Array<{ deadline: number; ready: () => void }>;
}
const slots = new WeakMap<SessionBlockSeller, CheckpointSlots>();
function checkpointSlot(session: SessionBlockSeller, deadline: number) {
  const state: CheckpointSlots = slots.get(session) ?? {
    active: 0,
    waiting: [],
  };
  slots.set(session, state);
  let ready: Promise<void> | undefined;
  if (state.active < BATCH_SESSION_DEFAULTS.maxPendingOperations)
    state.active++;
  else
    ready = new Promise<void>((resolve) => {
      const index = state.waiting.findIndex((item) => item.deadline > deadline);
      const entry = { deadline, ready: resolve };
      if (index < 0) state.waiting.push(entry);
      else state.waiting.splice(index, 0, entry);
    });
  return {
    ready,
    release() {
      const next = state.waiting.shift();
      if (next) next.ready();
      else if (--state.active === 0) slots.delete(session);
    },
  };
}
function writerTurn(admissions: boolean, previous?: WriterTurn): WriterTurn {
  if (previous?.admissions === admissions) return previous;
  let resolve!: () => void;
  const complete = new Promise<void>((done) => {
    resolve = done;
  });
  return {
    ...(previous && { previous: previous.complete }),
    complete,
    resolve,
    remaining: 0,
    first: [],
    continuations: [],
    advanced: 0,
    admissions,
  };
}
function releaseCheckpoint(turn: WriterTurn) {
  if (
    turn.first.length &&
    (!turn.continuations.length ||
      turn.advanced < MAX_FIRST_PREFIXES_BEFORE_CONTINUATION)
  ) {
    if (turn.continuations.length) turn.advanced++;
    turn.first.shift()!();
  } else {
    turn.advanced = 0;
    turn.continuations.shift()!();
  }
}
export async function writeBlock<T>(
  session: SessionBlockSeller,
  run: (release: () => void) => Promise<T>,
  checkpoint?: { first: boolean; deadline: number },
) {
  const admissions = checkpoint === undefined;
  const slot = checkpoint && checkpointSlot(session, checkpoint.deadline);
  if (slot?.ready) await slot.ready;
  const turn = writerTurn(admissions, writers.get(session));
  turn.remaining++;
  writers.set(session, turn);
  let released = false;
  function release() {
    if (released) return;
    released = true;
    slot?.release();
    if (--turn.remaining) {
      if (!admissions) releaseCheckpoint(turn);
      return;
    }
    turn.resolve();
    if (writers.get(session) === turn) writers.delete(session);
  }
  try {
    if (admissions || turn.remaining === 1) await turn.previous;
    else
      await new Promise<void>((ready) => {
        const queue = checkpoint?.first ? turn.first : turn.continuations;
        queue.push(ready);
      });
    return await run(release);
  } finally {
    release();
  }
}
