import { z } from 'zod/mini';

import { count, eligible, RULES } from './validation';

export const settlement = z.optional(
  z.nullable(
    z
      .strictObject({
        through: count,
        asOf: z.nullable(count),
        requests: eligible,
        approvedAtomic: count,
        capturedMicros: count,
        settledAtomic: z.nullable(count),
        mismatch: z.boolean(),
        distributed: z.boolean(),
      })
      .check(
        z.refine(
          (row) =>
            row.through % RULES.day === 0 &&
            (row.asOf === null
              ? row.settledAtomic === null
              : row.asOf >= row.through &&
                row.settledAtomic !== null &&
                row.settledAtomic <= row.approvedAtomic) &&
            (!row.distributed ||
              (!row.mismatch && row.settledAtomic === row.approvedAtomic)),
        ),
      ),
  ),
);
const common = {
  people: eligible,
  total: eligible,
  through: count,
  fingerprint: z.string().check(z.regex(/^[a-f0-9]{64}$/u)),
};
const volume = z
  .strictObject({ ...common, staged: count, acknowledged: count })
  .check(
    z.refine(
      (row) =>
        row.through % RULES.day === 0 &&
        row.people <= row.total &&
        row.acknowledged <= row.staged &&
        row.staged <= row.total,
    ),
  );
export const delivery = z.optional(
  z.nullable(
    z
      .strictObject({ ...common, duplicates: count, late: count })
      .check(
        z.refine(
          (row) =>
            row.through % RULES.day === 0 &&
            row.people <= row.total &&
            row.late <= row.total,
        ),
      ),
  ),
);
export const health = z.optional(
  z.nullable(
    z.strictObject({
      scanned: z.nullable(count),
      gap: z.nullable(count),
      volume: z.nullable(volume),
    }),
  ),
);
