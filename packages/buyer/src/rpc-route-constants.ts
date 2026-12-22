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
