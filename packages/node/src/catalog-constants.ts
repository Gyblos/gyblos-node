export const CATALOG_STATE = {
  IDLE: 'idle',
  LOADING: 'loading',
  READY: 'ready',
  EMPTY: 'empty',
  ERROR: 'error',
  STALE: 'stale',
} as const;
export const NETWORK_CATALOG = {
  MAX_SUGGESTIONS: 6,
  OFFER_LABEL_DIGITS: 4,
  MAX_MODELS: 64,
  MAX_KNOWN_OFFERS: 512,
  MAX_ANNOUNCEMENTS: 50,
  MAX_LOOKUP_PAGES: 8,
  REQUEST_MS: 5000,
  REFRESH_MS: 30_000,
  RETRY_MS: 5_000,
  ROUND_MS: 25_000,
  MAX_KNOWN_SELLERS: 4096,
  OPENING_READ_MS: 12_000,
  SECOND_LOOK_MS: 1000,
  SECOND_LOOK_LIMIT: 49,
  PAGE_CONCURRENCY: 4,
  POLL_MS: 1000,
  MODEL_PATTERN:
    /^[a-zA-Z0-9][a-zA-Z0-9._:-]*(?:\/[a-zA-Z0-9][a-zA-Z0-9._:-]*)*$/,
} as const;

export const CATALOG_DIAGNOSTICS = {
  component: 'desktop-catalog',
  operation: 'lookup',
  phase: 'continuation',
  code: 'CATALOG_PAGE_FAILED',
} as const;

export const CATALOG_REFRESH_DIAGNOSTICS = {
  component: CATALOG_DIAGNOSTICS.component,
  operation: 'browse',
  phase: 'refresh',
  code: 'CATALOG_REFRESH_FAILED',
} as const;
