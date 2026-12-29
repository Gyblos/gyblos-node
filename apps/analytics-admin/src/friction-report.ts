import { z } from 'zod/mini';

import {
  acquired,
  count,
  demand,
  eligible,
  model,
  modelLimit,
  RULES,
  small,
} from './validation';

const timing = z
  .strictObject({
    kind: z.enum(['external', 'playground', 'error']),
    accounts: eligible,
    p50: count,
    p95: count,
  })
  .check(z.refine((row) => row.p50 <= row.p95));
export const bands = {
  fast: 'Under 1 s',
  medium: '1 to under 3 s',
  slow: '3 s or more',
} as const;
export const windows = {
  external: 'External API',
  playground: 'Playground',
  error: 'First API error',
} as const;
const keys = z
  .strictObject({
    issued: eligible,
    accounts: eligible,
    attempted: count,
    successful: count,
    successfulOwners: count,
    unused: count,
    unsuccessful: count,
  })
  .check(
    z.refine(
      (row) =>
        row.accounts <= row.issued &&
        row.attempted <= row.issued &&
        row.issued - row.unused <= row.attempted &&
        row.successful <= row.issued - row.unused &&
        row.successfulOwners <= Math.min(row.successful, row.accounts) &&
        row.accounts - row.successfulOwners <= row.unsuccessful &&
        (row.successful === 0) === (row.successfulOwners === 0) &&
        row.successful + row.unsuccessful === row.issued,
    ),
  );
export const friction = z.strictObject({
  mix: z.nullable(
    z
      .strictObject({
        accounts: eligible,
        byok: small,
        shared: small,
        network: small,
        calls: eligible,
        gyblos: eligible,
        known: count,
        tokens: z.nullable(count),
        networkTokens: z.nullable(count),
      })
      .check(
        z.refine(
          (row) =>
            row.calls >= row.accounts &&
            row.calls >= row.gyblos &&
            row.known <= row.calls &&
            (row.shared === null
              ? row.byok === null && row.network === null
              : row.byok !== null &&
                row.network !== null &&
                row.shared + row.byok + row.network === row.accounts) &&
            (row.tokens === null
              ? row.networkTokens === null
              : row.networkTokens !== null &&
                row.networkTokens <= row.tokens &&
                row.known >= 2 * RULES.minimum),
        ),
      ),
  ),
  acquisition: z.nullable(acquired),
  keys: z.nullable(keys),
  first: z.array(timing).check(
    z.maxLength(Object.keys(windows).length),
    z.refine(
      (rows) => new Set(rows.map((row) => row.kind)).size === rows.length,
    ),
  ),
  models: z
    .array(z.strictObject({ model, accounts: eligible, returned: count }))
    .check(
      z.maxLength(modelLimit),
      z.refine(
        (rows) =>
          new Set(rows.map((row) => row.model)).size === rows.length &&
          rows.every((row) => row.accounts >= row.returned),
      ),
    ),
  bands: z
    .array(
      z.strictObject({
        band: z.enum(['fast', 'medium', 'slow']),
        accounts: eligible,
        returned: count,
      }),
    )
    .check(
      z.maxLength(Object.keys(bands).length),
      z.refine(
        (rows) =>
          new Set(rows.map((row) => row.band)).size === rows.length &&
          rows.every((row) => row.accounts >= row.returned),
      ),
    ),
  switching: z.nullable(
    z
      .strictObject({ eligible, network: count, paid: count })
      .check(
        z.refine(
          (row) => row.eligible >= row.network && row.paid <= row.network,
        ),
      ),
  ),
  demand,
  capacity: demand,
});
export type Data = z.infer<typeof friction>;
