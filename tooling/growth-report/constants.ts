export const GROWTH_REPORT = {
  exclusionsEnv: 'GYBLOS_GROWTH_EXCLUSIONS',
  creditsConfigEnv: 'GYBLOS_GROWTH_CREDITS_CONFIG',
  dayMs: 86_400_000,
  weekMs: 604_800_000,
  mondayOffsetMs: 259_200_000,
  isoDays: 7,
  thursdayIndex: 3,
  weekOneDay: 4,
  percentScale: 100,
  activeWindowWeeks: 4,
  activeWeeksRequired: 3,
  sellerWindowWeeks: 2,
  priceWindowWeeks: 4,
  paidPriceMinBuyers: 5,
  modelIdPattern: /^(?=.*[a-z])[a-z0-9][a-z0-9._-]{0,62}$/,
  cohortWeeks: 8,
  referencePricesPath: 'tooling/growth-report/reference-prices.json',
  verificationShareStatus: 'not measured yet',
  maxExclusionsBytes: 65_536,
  maxWranglerOutputBytes: 268_435_456,
} as const;

export const GROWTH_REFERENCE_BASES = {
  huggingFaceCard: 'hugging-face-card',
  nameAndHuggingFaceId: 'name-and-hugging-face-id',
} as const;

export const GROWTH_SOURCES = {
  collector: {
    app: 'apps/metrics-collector',
    database: 'gyblos-collector-mainnet',
    env: 'mainnet',
  },
  buyerAuth: { app: 'apps/buyer-auth', database: 'gyblos-buyer-auth' },
  credits: { app: 'apps/free-credits', database: 'gyblos-credits-mainnet' },
  discovery: {
    app: 'apps/discovery-index',
    database: 'gyblos-discovery-mainnet',
    env: 'mainnet',
  },
} as const;

export const GROWTH_TARGETS = {
  developers: { min: 30, max: 50 },
  payingBuyers: { min: 10, max: 15 },
  weeklyUsers: { min: 5, max: null },
  independentSellers: { min: 2, max: 3 },
} as const;

export const GROWTH_ERRORS = {
  exclusionsUnset: 'GYBLOS_GROWTH_EXCLUSIONS is not set.',
  creditsConfigUnset: 'GYBLOS_GROWTH_CREDITS_CONFIG is not set.',
  privateOutside: 'The private file must be outside the repository.',
  exclusionsRead: 'The exclusions file could not be read.',
  exclusionsShape: 'The exclusions file does not match the expected shape.',
  readOnly: 'Only a single read-only SELECT may run against D1.',
  wrangler: 'Wrangler could not run the D1 query.',
  wranglerOutput: 'Wrangler returned output the report cannot read.',
  referencesRead: 'The reference price file could not be read.',
  referencesShape:
    'The reference price file does not match the expected shape.',
  usage: 'Usage: growth-report [--local <persist-dir>]',
} as const;
