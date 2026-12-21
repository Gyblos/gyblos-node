import type { FollowedKeys, KeyFollowUp } from '@gyblos/node/buyer-api-keys';
import { BUYER_PAYMENT_REVIEW } from '@gyblos/node/constants';

type Reservation = ReturnType<FollowedKeys['reviewable']>[number];
export type KeyExpiryLookup = () => Promise<
  (reservation: Omit<Reservation, 'id' | 'keyId'>) => number | undefined
>;
export class KeyReviewFollowUp implements KeyFollowUp {
  private readonly paces = new Map<
    string,
    { since: number; ms: number; ended: boolean }
  >();
  private failedReads = 0;
  private timer?: NodeJS.Timeout;
  private stopped = false;
  constructor(private readonly until: KeyExpiryLookup) {}
  schedule(keys: FollowedKeys) {
    const rows = this.followed(keys);
    if (this.stopped || this.timer || !rows.length) return;
    const delay = Math.min(...rows.map((row) => this.pace(row).ms));
    this.timer = setTimeout(() => {
      void this.run(keys).finally(() => {
        this.timer = undefined;
        this.schedule(keys);
      });
    }, delay);
    this.timer.unref();
  }
  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }
  private pace(row: Reservation) {
    let pace = this.paces.get(row.id);
    if (!pace)
      this.paces.set(
        row.id,
        (pace = {
          since: Date.now(),
          ms: BUYER_PAYMENT_REVIEW.followUpMs,
          ended: false,
        }),
      );
    return pace;
  }
  private followed(keys: FollowedKeys) {
    const rows = keys.reviewable();
    for (const id of this.paces.keys())
      if (!rows.some((row) => row.id === id)) this.paces.delete(id);
    return rows.filter((row) => !this.pace(row).ended);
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
        this.pace(row).ended = true;
    }
    if (!this.stopped && this.followed(keys).length)
      await keys.reconcileAbandoned(true).catch(() => {});
    for (const row of this.followed(keys)) {
      const pace = this.pace(row);
      if (Date.now() - pace.since >= BUYER_PAYMENT_REVIEW.followUpFastForMs)
        pace.ms = Math.min(pace.ms * 2, BUYER_PAYMENT_REVIEW.followUpMaxMs);
    }
  }
}
