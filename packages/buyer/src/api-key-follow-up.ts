import type { FollowedKeys, KeyFollowUp } from '@gyblos/node/buyer-api-keys';
import { BUYER_PAYMENT_REVIEW } from '@gyblos/node/constants';

type Reservation = ReturnType<FollowedKeys['reviewable']>[number];
export type KeyExpiryLookup = () => Promise<
  (reservation: Omit<Reservation, 'id' | 'keyId'>) => number | undefined
>;
export class KeyReviewFollowUp implements KeyFollowUp {
  private readonly ended = new Set<string>();
  private failedReads = 0;
  private timer?: NodeJS.Timeout;
  private stopped = false;
  constructor(private readonly until: KeyExpiryLookup) {}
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
    for (const id of this.ended)
      if (!rows.some((row) => row.id === id)) this.ended.delete(id);
    return rows.filter((row) => !this.ended.has(row.id));
  }
  private async run(keys: FollowedKeys) {
    const expiry = await this.until().catch(() => undefined);
    if (!expiry) {
      if (++this.failedReads >= BUYER_PAYMENT_REVIEW.followUpReadFailures)
        this.stopped = true;
      return;
    }
    this.failedReads = 0;
    for (const row of this.followed(keys)) {
      const expiresAt = expiry(row);
      if (expiresAt === undefined || expiresAt <= Date.now())
        this.ended.add(row.id);
    }
    if (!this.stopped && this.followed(keys).length)
      await keys.reconcileAbandoned(true).catch(() => {});
  }
}
