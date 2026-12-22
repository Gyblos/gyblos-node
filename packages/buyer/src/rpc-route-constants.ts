export const BUYER_RPC_ROUTE_DIAGNOSTICS = {
  component: 'buyer-rpc-route',
  operation: 'route',
  phases: { TOKEN: 'token', PROXY: 'proxy' },
  codes: {
    TOKEN_UNAVAILABLE: 'BUYER_RPC_TOKEN_UNAVAILABLE',
    PROXY_REFUSED: 'BUYER_RPC_PROXY_REFUSED',
    PROXY_UNREACHABLE: 'BUYER_RPC_PROXY_UNREACHABLE',
  },
} as const;

export const BUYER_RPC_PROXY_ATTEMPT = {
  readMs: 1_000,
  sendMs: 5_000,
  coolDownMs: 300_000,
} as const;
