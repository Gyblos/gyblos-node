import type { SellerRentReclaimer } from '@gyblos/payments-upto/batch-rent-reclaim';

export interface SellerRentSchedule {
  close(): Promise<void>;
}

export function startSellerRentReclaim(options: {
  reclaimer: SellerRentReclaimer;
  failed(error: unknown): void;
  firstSweepMs: number;
  sweepMs: number;
}): SellerRentSchedule {
  const controller = new AbortController();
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
          if (!controller.signal.aborted) arm(options.sweepMs);
        });
    }, ms);
    timer.unref();
  };
  arm(options.firstSweepMs);
  return {
    async close() {
      controller.abort();
      clearTimeout(timer);
      await inFlight;
    },
  };
}
