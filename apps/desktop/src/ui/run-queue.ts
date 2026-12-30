import type { PendingPayment } from './pending-payment';
import { QUESTION_PHASE, type QuestionPhase } from './question-phase';

export function createRunQueue(
  onBusy?: (busy: boolean) => void,
  onPhase?: (phase: QuestionPhase) => void,
) {
  let active = 0;
  let queued = 0;
  const waiting = new Set<() => void>();
  const start = () => {
    if (active++ === 0) onPhase?.(QUESTION_PHASE.SENDING);
  };
  const settle = () => {
    if (active === 0)
      onPhase?.(queued > 0 ? QUESTION_PHASE.SENDING : QUESTION_PHASE.NONE);
  };
  const leave = () => {
    active--;
    for (const wake of waiting) wake();
    waiting.clear();
    settle();
    onBusy?.(active > 0);
  };
  return {
    enter() {
      start();
      onBusy?.(true);
    },
    leave,
    answering() {
      onPhase?.(QUESTION_PHASE.ANSWERING);
    },
    async next({ live, stopped, check }: PendingPayment) {
      queued++;
      while (active && live())
        await Promise.race([
          new Promise<void>((resolve) => waiting.add(resolve)),
          stopped,
        ]);
      queued--;
      if (!live()) {
        settle();
        return false;
      }
      start();
      let ready = false;
      try {
        ready = (await check?.()) !== false && live();
      } finally {
        if (ready) onBusy?.(true);
        else leave();
      }
      return ready;
    },
  };
}
