export const INGEST = {
  enabled: '1',
  browser: 'gateway-browser',
  landing: 'public-landing',
  server: 'gateway-server',
  blocked: 404,
  retention: 2592000000,
  prune: 2000,
  pages: 16,
  factBytes: 1024,
  future: 300000,
} as const;

export const COHORT = {
  day: 86_400_000,
  week: 7,
  month: 30,
  retention: 90,
  minimum: 10,
  partitions: 4,
  version: 1,
} as const;
