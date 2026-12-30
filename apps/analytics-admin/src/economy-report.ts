import { z } from 'zod/mini';

import { count, eligible, model, modelLimit } from './validation';

export const sellerName = z.string().check(z.regex(/^seller-[0-9]{2,4}$/u));
const authorized = {
  accounts: eligible,
  calls: eligible,
  revenue: count,
  approved: count,
};
export const group = z
  .strictObject({
    ...authorized,
    dimension: z.enum(['model', 'seller', 'provider', 'buyer']),
    label: z.string(),
    spread: z.int(),
  })
  .check(
    z.refine((row) => {
      if (row.calls < row.accounts || row.spread !== row.revenue - row.approved)
        return false;
      if (row.dimension === 'model')
        return (
          row.label.startsWith('managed/') && model.safeParse(row.label).success
        );
      if (row.dimension === 'seller')
        return sellerName.safeParse(row.label).success;
      return row.dimension === 'buyer'
        ? /^buyer-[0-9]{2,4}$/u.test(row.label)
        : /^provider-[0-9]{2,4}$/u.test(row.label);
    }),
  );
const capacity = 200;
export const sellers = 64;
const kinds = 3;
const occupancy = z
  .strictObject({
    label: sellerName,
    slots: z.int().check(z.positive(), z.lte(capacity)),
    accounts: eligible,
    calls: eligible,
    busy: count,
  })
  .check(z.refine((row) => row.accounts <= row.calls));
const capital = z
  .strictObject({ asOf: count, open: count, locked: count })
  .check(z.refine((row) => row.open > 0 || row.locked === 0));
export const economics = z
  .strictObject({
    groups: z.array(group).check(
      z.maxLength(modelLimit + kinds * sellers),
      z.refine(
        (items) =>
          new Set(items.map((item) => item.label)).size === items.length,
      ),
    ),
    alternates: z.nullable(
      z
        .strictObject(authorized)
        .check(z.refine((row) => row.calls >= row.accounts)),
    ),
    occupancy: z.array(occupancy).check(
      z.maxLength(sellers),
      z.refine(
        (items) =>
          new Set(items.map((item) => item.label)).size === items.length,
      ),
    ),
    capital: z.nullable(capital),
    mismatch: z.boolean(),
  })
  .check(
    z.refine((row) => !row.mismatch || (!row.groups.length && !row.alternates)),
  );
export type EconomyData = z.infer<typeof economics>;
