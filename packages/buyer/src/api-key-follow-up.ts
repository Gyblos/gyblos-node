import type { FollowedKeys, KeyFollowUp } from '@gyblos/node/buyer-api-keys';
import { BUYER_PAYMENT_REVIEW } from '@gyblos/node/constants';
import { bounded } from '@gyblos/node/operation';
import type { AwaitedQuestions } from '@gyblos/payments-upto/batch-session';

import type { CredentialGate } from './channel-reconcile-observer';

export type SellerReconcile = (
  signal: AbortSignal,
  sellerNodeId?: string,
) => Promise<unknown>;
export type BindKeyReview = (
  blocked: CredentialGate,
  review: () => Promise<void>,
  sellers: () => string[],
  awaited: AwaitedQuestions,
) => void;
export interface KeyReviewState {
  keysBlocked?: CredentialGate;
  reviewKeys?: () => Promise<void>;
  keySellers?: () => string[];
  awaitedQuestions?: AwaitedQuestions;
}
interface PoolRow {
  expiresAt: number;
  requestId: string | null;
  uncertain: boolean;
}
export type KeyPoolLookup = () => Promise<
  (sellerNodeId: string) => PoolRow | undefined
>;
interface Followed {
  id: string;
  sellerNodeId: string;
}
export class KeyReviewFollowUp implements KeyFollowUp {
  private readonly paces = new Map<
    string,
    { since: number; ms: number; ended: boolean }
  >();
  private readonly proven = new Map<string, Followed & { requestId: string }>();
  private failedReads = 0;
  private timer?: NodeJS.Timeout;
  private stopped = false;
  constructor(
    private readonly lookup: KeyPoolLookup,
    private readonly reconcile?: SellerReconcile,
  ) {}
  followProven(sellerNodeId: string, requestId: string) {
    const id = JSON.stringify([sellerNodeId, requestId]);
    if (!this.stopped) this.proven.set(id, { id, sellerNodeId, requestId });
  }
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
  private pace(row: Followed) {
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
  private followed(keys: FollowedKeys): Followed[] {
    const rows = [...keys.reviewable(), ...this.proven.values()];
    for (const id of this.paces.keys())
      if (!rows.some((row) => row.id === id)) this.paces.delete(id);
    return rows.filter((row) => !this.pace(row).ended);
  }
  private async reconcileSellers(followed: Followed[]) {
    const deadline = AbortSignal.timeout(BUYER_PAYMENT_REVIEW.deadlineMs);
    const sellers = new Set(followed.map((row) => row.sellerNodeId));
    await Promise.allSettled(
      [...sellers].map((id) =>
        bounded(Promise.resolve(this.reconcile?.(deadline, id)), deadline),
      ),
    );
  }
  private async run(keys: FollowedKeys) {
    const pool = await this.lookup().catch(() => undefined);
    if (!pool) {
      if (++this.failedReads >= BUYER_PAYMENT_REVIEW.followUpReadFailures)
        this.stopped = true;
      return;
    }
    this.failedReads = 0;
    for (const [id, row] of this.proven) {
      const current = pool(row.sellerNodeId);
      if (current?.requestId !== row.requestId || !current.uncertain)
        this.proven.delete(id);
    }
    for (const row of this.followed(keys)) {
      const expiresAt = pool(row.sellerNodeId)?.expiresAt;
      if (expiresAt !== undefined && expiresAt > Date.now()) continue;
      this.pace(row).ended = true;
      this.proven.delete(row.id);
    }
    const followed = this.followed(keys);
    if (this.stopped || !followed.length) return;
    if (followed.some((row) => !this.proven.has(row.id)))
      await keys.reconcileAbandoned(true).catch(() => {});
    else await this.reconcileSellers(followed);
    for (const row of this.followed(keys)) {
      const pace = this.pace(row);
      if (Date.now() - pace.since >= BUYER_PAYMENT_REVIEW.followUpFastForMs)
        pace.ms = Math.min(pace.ms * 2, BUYER_PAYMENT_REVIEW.followUpMaxMs);
    }
  }
}
