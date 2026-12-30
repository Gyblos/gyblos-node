import { z } from 'zod/mini';

import { count, eligible } from './validation';

const outcome = z.enum([
  'byok_saved',
  'byok_save_failed',
  'byok_removed',
  'byok_remove_failed',
  'claim_existing',
  'claim_granted',
  'claim_returned',
  'claim_login',
  'claim_full',
  'claim_young',
  'claim_disabled',
  'claim_other',
  'claim_expired',
  'claim_unavailable',
]);
export const labels: Record<z.infer<typeof outcome>, string> = {
  byok_saved: 'Provider key saved',
  byok_save_failed: 'Provider save failed',
  byok_removed: 'Provider key removed',
  byok_remove_failed: 'Provider removal failed',
  claim_existing: 'Grant already active',
  claim_granted: 'Granted after eligibility check',
  claim_returned: 'Grant returned, prior state unknown',
  claim_login: 'Buyer login needed',
  claim_full: 'Campaign full',
  claim_young: 'GitHub account too new',
  claim_disabled: 'Campaign disabled',
  claim_other: 'Assigned to a different buyer',
  claim_expired: 'Grant expired',
  claim_unavailable: 'Service or response unavailable',
};
const exits = z.strictObject({
  declined: count,
  cancelled: count,
  expired: count,
  failed: count,
  denied: count,
  abandoned: count,
  pending: count,
});
export const logins = z
  .strictObject({
    attempts: eligible,
    completed: eligible,
    accounts: eligible,
    registered: count,
    exits: z.optional(exits),
  })
  .check(
    z.refine(
      (row) =>
        row.attempts >= row.completed &&
        row.completed >= row.accounts &&
        row.registered <= row.accounts &&
        (!row.exits ||
          Object.values(row.exits).reduce(
            (sum, n) => sum + n,
            row.completed,
          ) === row.attempts),
    ),
  );
export const setupActions = z
  .array(
    z
      .strictObject({
        kind: outcome,
        accounts: eligible,
        total: eligible,
      })
      .check(z.refine((row) => row.total >= row.accounts)),
  )
  .check(
    z.maxLength(Object.keys(labels).length),
    z.refine(
      (rows) => new Set(rows.map((row) => row.kind)).size === rows.length,
    ),
  );
const hold = z
  .strictObject({
    accounts: eligible,
    calls: eligible,
    amount: count,
    oldest: count,
  })
  .check(z.refine((row) => row.accounts <= row.calls));
const review = z
  .strictObject({
    accounts: eligible,
    orders: eligible,
    associated: count,
    oldest: count,
  })
  .check(z.refine((row) => row.accounts <= row.orders));
const reason = z
  .strictObject({
    reason: z.enum(['refund', 'dispute']),
    accounts: eligible,
    orders: eligible,
  })
  .check(z.refine((row) => row.accounts <= row.orders));
export const attention = z
  .strictObject({
    holds: z.nullable(hold),
    due: z.nullable(hold),
    reviews: z.nullable(review),
    reasons: z.array(reason).check(
      z.maxLength(2),
      z.refine(
        (rows) => new Set(rows.map((row) => row.reason)).size === rows.length,
      ),
    ),
  })
  .check(
    z.refine(
      ({ holds, due }) =>
        !due ||
        (!!holds &&
          due.accounts <= holds.accounts &&
          due.amount <= holds.amount &&
          due.calls <= holds.calls &&
          due.oldest <= holds.oldest),
    ),
  );
