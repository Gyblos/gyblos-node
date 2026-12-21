import type { BuyerKeyReservation } from './buyer-api-key-state';
import { BUYER_PAYMENT_REVIEW } from './constants';

export type KeyReviewUntil = (
  reservation: Omit<BuyerKeyReservation, 'id' | 'keyId'>,
) => Promise<number | undefined>;
export interface FollowedKeys {
  reviewable(): BuyerKeyReservation[];
  reconcileAbandoned(manual: boolean): Promise<void>;
}
export class KeyReviewFollowUp {
  private readonly expired = new Set<string>();
  private timer?: NodeJS.Timeout;
  private stopped = false;
  constructor(private readonly until: KeyReviewUntil) {}
  schedule(keys: FollowedKeys) {
    if (this.stopped || this.timer || !this.followed(keys).length) return;
    this.timer = setTimeout(() => {
      void this.run(keys).finally(() => {
        this.timer = undefined;
        this.schedule(keys);
      });
    }, BUYER_PAYMENT_REVIEW.followUpMs);
    this.timer.unref();
  }
  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }
  private followed(keys: FollowedKeys) {
    const rows = keys.reviewable();
    for (const id of this.expired)
      if (!rows.some((row) => row.id === id)) this.expired.delete(id);
    return rows.filter((row) => !this.expired.has(row.id));
  }
  private async run(keys: FollowedKeys) {
    for (const row of this.followed(keys)) {
      const expiresAt = await this.until(row).catch(() => undefined);
      if (expiresAt === undefined || expiresAt <= Date.now())
        this.expired.add(row.id);
    }
    if (!this.stopped && this.followed(keys).length)
      await keys.reconcileAbandoned(true).catch(() => {});
  }
}
