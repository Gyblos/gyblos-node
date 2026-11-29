import { TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';

import { PAYMENT_LIMITS } from './limits';

export { SYSTEM_PROGRAM_ADDRESS } from '@solana-program/system';

export { TOKEN_PROGRAM_ADDRESS };

export const UPTO_CHANNEL_SETTINGS = {
  tokenProgram: TOKEN_PROGRAM_ADDRESS,
  withdrawDelaySeconds: 300,
  maxTimeoutSeconds: PAYMENT_LIMITS.maxTimeoutSeconds,
} as const;
