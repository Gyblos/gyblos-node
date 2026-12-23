import { reviewPayment } from '@gyblos/node/buyer-payment-review';
import { BUYER_PAYMENT_REVIEW } from '@gyblos/node/constants';
import type { BuyerApiPolicy } from '@gyblos/protocol/buyer-api';

import type { X402Budget } from './x402-budget';
import type { X402Client } from './x402-client';
import { PaidSellerLimitError } from './x402-model';
import type { ObservedCharge } from './x402-uncertain';

export type ReviewCharge = (
  ref: Parameters<Parameters<X402Budget['review']>[0]>[0],
  policy: BuyerApiPolicy,
  signal?: AbortSignal,
) => Promise<ObservedCharge | undefined>;

export async function checkPayment(
  budget: X402Budget,
  review: ReviewCharge,
  client: X402Client,
) {
  let reviewed: BuyerApiPolicy | undefined;
  const confirmed = await budget.review(async (ref, policy) => {
    const charge = await review(ref, policy);
    if (charge) reviewed = policy;
    return charge;
  });
  const scope = reviewed ?? client.policy();
  if (scope) {
    try {
      await client.reconcileReviewedPool(scope);
    } catch {
      if (confirmed)
        throw new PaidSellerLimitError(
          reviewed
            ? 'This payment is confirmed. Check channel status in Billing before spending again.'
            : 'Channel status is still uncertain. Check again after settlement.',
        );
    }
  }
  if (!confirmed) throw new Error('Unconfirmed payment');
}

export function chargeFollowUp(
  budget: Pick<X402Budget, 'summary' | 'review'>,
  stopped: () => boolean,
  { review, changed }: { review?: ReviewCharge; changed?(): void } = {},
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;
  let wait: number = BUYER_PAYMENT_REVIEW.followUpMs;
  const uncertain = async () => (await budget.summary()).uncertain ?? [];
  const pass = async (observe: ReviewCharge) => {
    const before = await uncertain();
    if (before.length === 0) return;
    await budget.review((ref, policy) =>
      reviewPayment((signal) => observe(ref, policy, signal)),
    );
    const left = await uncertain();
    if (before.some(({ id }) => !left.some((item) => item.id === id)))
      changed?.();
  };
  const run = async (observe: ReviewCharge) => {
    running = true;
    again = false;
    await pass(observe).catch(() => {});
    running = false;
    const left = await uncertain().catch(() => []);
    if (left.length === 0 || stopped() || timer) return;
    if (again) {
      wait = BUYER_PAYMENT_REVIEW.followUpMs;
      if (!running) void run(observe);
      return;
    }
    timer = setTimeout(() => {
      timer = undefined;
      if (!stopped()) void run(observe);
    }, wait);
    timer.unref();
    wait = Math.min(wait * 2, BUYER_PAYMENT_REVIEW.followUpMaxMs);
  };
  return (fresh = false) => {
    if (running && fresh) again = true;
    if (!review || running || stopped()) return;
    if (timer && !fresh) return;
    clearTimeout(timer);
    timer = undefined;
    wait = BUYER_PAYMENT_REVIEW.followUpMs;
    void run(review);
  };
}
