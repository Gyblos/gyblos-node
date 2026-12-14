import type { SellerRentReclaimer } from './batch-rent-reclaim';
import { SELLER_RENT_SCHEDULE } from './constants';

interface SellerRentSchedule {
  close(): Promise<void>;
}

export function startSellerRentReclaim(options: {
  reclaimer: SellerRentReclaimer;
  failed(error: unknown): void;
  firstSweepMs?: number;
  sweepMs?: number;
  closeMs?: number;
}): SellerRentSchedule {
  const controller = new AbortController();
  const sweepMs = options.sweepMs ?? SELLER_RENT_SCHEDULE.sweepMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;
  const arm = (ms: number) => {
    timer = setTimeout(() => {
      timer = undefined;
      inFlight = options.reclaimer
        .sweep(controller.signal)
        .then(
          () => undefined,
          (error: unknown) => options.failed(error),
        )
        .finally(() => {
          inFlight = undefined;
          if (!controller.signal.aborted) arm(sweepMs);
        });
    }, ms);
    timer.unref();
  };
  arm(options.firstSweepMs ?? SELLER_RENT_SCHEDULE.firstSweepMs);
  return {
    async close() {
      controller.abort();
      clearTimeout(timer);
      let bound: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        inFlight,
        new Promise<void>((resolve) => {
          bound = setTimeout(
            resolve,
            options.closeMs ?? SELLER_RENT_SCHEDULE.closeMs,
          );
        }),
      ]);
      clearTimeout(bound);
    },
  };
}
