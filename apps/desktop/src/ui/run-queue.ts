import type { PendingPayment } from './pending-payment';

export function createRunQueue() {
  let active = 0;
  const waiting = new Set<() => void>();
  return {
    enter() {
      active++;
    },
    leave() {
      active--;
      for (const wake of waiting) wake();
      waiting.clear();
      return active > 0;
    },
    async next({ live, stopped }: PendingPayment) {
      while (active && live())
        await Promise.race([
          new Promise<void>((resolve) => waiting.add(resolve)),
          stopped,
        ]);
      if (!live()) return false;
      active++;
      return true;
    },
  };
}
