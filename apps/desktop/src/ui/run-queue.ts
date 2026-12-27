import type { PendingPayment } from './pending-payment';

export function createRunQueue(onBusy?: (busy: boolean) => void) {
  let active = 0;
  const waiting = new Set<() => void>();
  const leave = () => {
    active--;
    for (const wake of waiting) wake();
    waiting.clear();
    onBusy?.(active > 0);
  };
  return {
    enter() {
      active++;
      onBusy?.(true);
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
        if (ready) onBusy?.(true);
        else leave();
      }
      return ready;
    },
  };
}
