export const BUYER_DOCTOR_CHECKS = {
  HOME: 'home',
  CONFIG: 'config',
  SIGN_IN: 'sign-in',
  RPC: 'rpc',
  USDC: 'usdc',
  SOL: 'sol',
  DISCOVERY: 'discovery',
} as const;
export const BUYER_DOCTOR_FLAGS = { ONLINE: '--online' } as const;

export const UNSAFE_BUYER_HOME =
  'The buyer folder could not be checked safely. Make sure it belongs to you and only you can open it (`chmod 700`); its settings and keys were left as they are.';
