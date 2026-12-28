export const INGEST = {
  enabled: '1',
  browser: 'gateway-browser',
  server: 'gateway-server',
  blocked: 404,
  retention: 2592000000,
  prune: 2000,
  pages: 16,
  factBytes: 1024,
  future: 300000,
} as const;
