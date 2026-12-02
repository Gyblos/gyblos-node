// Loopback ports, host URLs, accepted Host names and the explorer origin.
export const LOCALHOST = '127.0.0.1';

export const PORTS = {
  buyerProxy: 4031,
  seller: 4032,
  desktopBuyer: 4033,
  buyerGateway: 4034,
} as const;

export const IPV6_LOOPBACK = '[::1]';

const LOCALHOST_NAME = 'localhost';

// Host header names accepted by loopback-bound HTTP servers (DNS rebinding guard).
export const LOOPBACK_HOST_NAMES = [
  LOCALHOST,
  LOCALHOST_NAME,
  IPV6_LOOPBACK,
] as const;

const EXPLORER_ORIGIN = 'https://explorer.solana.com';

export const explorerUrl = (signature: string) =>
  `${EXPLORER_ORIGIN}/tx/${signature}?cluster=devnet`;
