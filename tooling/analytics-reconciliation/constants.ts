export const FLAGS = {
  FINALIZED: '--finalized',
  STATEMENT: '--statement',
} as const;
export const PATH = {
  DIRECT: 'iroh',
  GATEWAY: 'gateway',
  NATIVE: 'gateway-iroh',
} as const;
export type Source = (typeof PATH)[keyof typeof PATH];
export const PROOF = { RECEIPT: 'bilateral', BATCH: 'batch' } as const;
export const PAYOUT = {
  UNVERIFIED: 'unverified',
  MATCHED: 'matched',
  MISMATCH: 'mismatch',
  PENDING: 'pending',
} as const;
export const ERRORS = {
  REJECTED: 'Evidence rejected',
  UNAVAILABLE: 'Finality unavailable',
} as const;
export const BOUNDS = {
  bytes: 8_388_608,
  channels: 32,
  history: 256,
  parties: 4,
  signature: 90,
} as const;
