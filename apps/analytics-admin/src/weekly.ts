import { z } from 'zod/mini';

import { group, sellerName, sellers } from './economy-report';
import { acquired, count, eligible, model, modelLimit } from './validation';

const cards = z
  .strictObject({ accounts: eligible, attempts: eligible, failed: count })
  .check(
    z.refine(
      (row) => row.accounts <= row.attempts && row.failed <= row.attempts,
    ),
  );
const latency = z
  .strictObject({
    label: sellerName,
    p95: count,
    accounts: eligible,
    calls: eligible,
  })
  .check(z.refine((row) => row.accounts <= row.calls));
const pressure = z
  .strictObject({
    model,
    accounts: eligible,
    attempts: eligible,
    affected: count,
    rejected: count,
  })
  .check(
    z.refine(
      (row) =>
        row.model.startsWith('managed/') &&
        row.attempts >= row.accounts &&
        row.affected <= row.accounts &&
        row.rejected <= row.attempts &&
        row.affected <= row.rejected,
    ),
  );
const sample = z.strictObject({
  activation: z.nullable(acquired),
  cards: z.nullable(cards),
  latency: z.array(latency).check(
    z.maxLength(sellers),
    z.refine(
      (items) => items.length === new Set(items.map((row) => row.label)).size,
    ),
  ),
  capacity: z.array(pressure).check(
    z.maxLength(modelLimit),
    z.refine(
      (items) => items.length === new Set(items.map((row) => row.model)).size,
    ),
  ),
});
export const comparison = z.strictObject({
  through: count,
  previous: sample,
  latest: sample,
  margin: z.array(group).check(
    z.maxLength(modelLimit),
    z.refine(
      (items) =>
        items.every((row) => row.dimension === 'model') &&
        items.length === new Set(items.map((row) => row.label)).size,
    ),
  ),
});
export type Comparison = z.infer<typeof comparison>;
