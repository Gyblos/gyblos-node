import { z } from 'zod/mini';

import { eligible, small } from './validation';

export const audience = {
  all: 'All visits',
  ai: 'AI assistants',
  search: 'Search',
  github: 'GitHub',
  social: 'Social',
  none: 'Unattributed',
  'launch-en': 'Launch · English',
  'launch-es': 'Launch · Spanish',
  bitacora: 'Bitácora',
  en: 'English',
  es: 'Spanish',
} as const;
export const dimensions = {
  all: 'Overview',
  source: 'Campaign source',
  referrer: 'Referrer',
  campaign: 'Campaign',
  language: 'Language',
} as const;
const sources = z.enum(['ai', 'search', 'github', 'social', 'none']);
const totals = {
  views: eligible,
  clicked: eligible,
  arrived: eligible,
  accounts: eligible,
  signed: small,
  registered: small,
  keys: small,
  activated: small,
};
const group = z
  .discriminatedUnion('dimension', [
    z.strictObject({
      ...totals,
      dimension: z.literal('all'),
      label: z.literal('all'),
    }),
    z.strictObject({
      ...totals,
      dimension: z.literal('source'),
      label: sources,
    }),
    z.strictObject({
      ...totals,
      dimension: z.literal('referrer'),
      label: sources,
    }),
    z.strictObject({
      ...totals,
      dimension: z.literal('campaign'),
      label: z.enum(['launch-en', 'launch-es', 'bitacora', 'none']),
    }),
    z.strictObject({
      ...totals,
      dimension: z.literal('language'),
      label: z.enum(['en', 'es']),
    }),
  ])
  .check(
    z.refine((row) => {
      const values = [
        row.views,
        row.clicked,
        row.arrived,
        row.accounts,
        row.signed,
        row.registered,
        row.keys,
        row.activated,
      ];
      return values.every(
        (value, i) =>
          i === 0 || value === null || value <= (values[i - 1] ?? 0),
      );
    }),
  );
const groups = 17;
export const landing = z.array(group).check(
  z.maxLength(groups),
  z.refine((rows) => {
    if (!rows.length) return true;
    const total = rows.find((row) => row.dimension === 'all');
    return (
      !!total &&
      new Set(rows.map((row) => row.dimension + '/' + row.label)).size ===
        rows.length &&
      rows.every(
        (row) =>
          row.views <= total.views &&
          row.accounts <= total.accounts &&
          row.arrived <= total.arrived &&
          row.clicked <= total.clicked,
      )
    );
  }),
);
