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

export const DAMAGED_BUYER_ROLE =
  'The role.json in the buyer home is damaged or cannot be opened. Make sure it belongs to you and only you can open it (`chmod 600`). Do not delete the buyer home: it holds your wallet key.';
export const MISSING_BUYER_ROLE =
  'The buyer settings are here but role.json is missing. Restore it with `gyblos setup --role buyer --mint <asset>`, where <asset> is the `asset` value in the buyer config.toml. It keeps your wallet key.';
export const UNSAFE_BUYER_HOME =
  'The buyer folder could not be checked safely. Make sure it belongs to you and only you can open it (`chmod 700`); its settings and keys were left as they are.';
