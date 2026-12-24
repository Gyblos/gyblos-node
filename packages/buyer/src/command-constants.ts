export const BUYER_COMMANDS = {
  LOGIN: 'login',
  LOGOUT: 'logout',
  WHOAMI: 'whoami',
  START: 'start',
  FREE: 'free',
  CHAT: 'chat',
  INIT: 'init',
  SETUP: 'setup',
  AUTO: 'auto',
  WHEN_EXHAUSTED: 'when-exhausted',
  MAX_CHANNELS: 'max-channels',
  MAX: 'max',
  BALANCE: 'balance',
  DOCTOR: 'doctor',
  AGENT: 'agent',
  WITHDRAW: 'withdraw',
  SELLERS: 'sellers',
  CHANNELS: 'channels',
  CODE: 'code',
  UPDATE: 'update',
  WALLET: 'wallet',
  KEYS: 'keys',
  QUICKSTART: 'quickstart',
} as const;

export const BUYER_LOGOUT_FLAGS = { ALL: '--all' } as const;
export const BUYER_INIT_FLAGS = {
  ADVANCED: '--advanced',
  HELP: '--help',
  NETWORK: '--network',
} as const;
export const BUYER_WALLET_COMMANDS = { ADDRESS: 'address' } as const;
export const BUYER_KEYS_COMMANDS = {
  CREATE: 'create',
  LIST: 'list',
  REVOKE: 'revoke',
} as const;
export const BUYER_HELP_FLAGS: readonly string[] = [
  BUYER_INIT_FLAGS.HELP,
  '-h',
];
