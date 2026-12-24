import type { PendingPayment } from './pending-payment';

export function createRunQueue() {
  let active = 0;
  const waiting = new Set<() => void>();
  const leave = () => {
    active--;
    for (const wake of waiting) wake();
    waiting.clear();
    return active > 0;
  };
  return {
    enter() {
      active++;
    },
    leave,
    async next({ live, stopped, check }: PendingPayment) {
      while (active && live())
        await Promise.race([
          new Promise<void>((resolve) => waiting.add(resolve)),
          stopped,
        ]);
      if (!live()) return false;
      active++;
      let ready = false;
      try {
        ready = (await check?.()) !== false && live();
      } finally {
        if (!ready) leave();
      }
      return ready;
    },
  };
}
