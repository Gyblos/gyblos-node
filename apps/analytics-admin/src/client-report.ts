import { z } from 'zod/mini';

import { count, eligible, RULES } from './validation';

const milliseconds = z
  .int()
  .check(z.nonnegative(), z.lte(RULES.clientDuration));
const percentiles = z
  .strictObject({
    accounts: eligible,
    samples: eligible,
    p50: milliseconds,
    p90: milliseconds,
    p95: milliseconds,
    p99: milliseconds,
  })
  .check(
    z.refine(
      (row) =>
        row.samples >= row.accounts &&
        row.p50 <= row.p90 &&
        row.p90 <= row.p95 &&
        row.p95 <= row.p99,
    ),
  );
export const client = z
  .strictObject({
    accounts: eligible,
    samples: eligible,
    streamed: z.nullable(eligible),
    observed: z.nullable(count),
    completed: count,
    cancelled: count,
    interrupted: count,
    failed: count,
    empty: count,
    text: z.nullable(percentiles),
  })
  .check(
    z.refine((row) => {
      const { text, streamed, observed } = row;
      return (
        row.samples >= row.accounts &&
        row.completed +
          row.cancelled +
          row.interrupted +
          row.failed +
          row.empty ===
          row.samples &&
        (streamed === null
          ? observed === null && text === null
          : observed !== null &&
            observed <= streamed &&
            streamed <= row.samples &&
            row.interrupted <= observed &&
            observed <= row.completed + row.cancelled + row.interrupted &&
            (!text ||
              (text.accounts <= row.accounts &&
                text.samples <= row.completed &&
                text.samples + row.interrupted <= observed &&
                observed <= text.samples + row.interrupted + row.cancelled)))
      );
    }),
  );
