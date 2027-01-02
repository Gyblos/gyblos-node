import { SOLANA_NETWORKS, type SolanaNetwork } from './network';

export const LOGIN_REFRESH_EARLY_MS = 45_000;

export const LOGIN_ACTION = {
  CREDIT_USDC: 'credit-usdc',
  CREDIT_STATUS: 'credit-status',
  CREDIT_CLAIM: 'credit-claim',
  START: 'start',
  LINK: 'link',
  CANCEL: 'cancel',
  LOGOUT: 'logout',
  ALL: 'logout-all',
  REFRESH: 'refresh',
  RETURN: 'return',
} as const;
export type LoginAction = (typeof LOGIN_ACTION)[keyof typeof LOGIN_ACTION];
export const LOGIN_STATE = {
  CHECK: 'checking',
  RECOVERY: 'recovery',
  OUT: 'out',
  WAIT: 'waiting',
  CODE: 'code',
  LINK: 'link',
  ACTIVE: 'active',
  FAILED: 'failed',
  MISMATCH: 'mismatch',
  ENDING: 'ending',
  REVOKE_FAILED: 'revoke-failed',
} as const;
const S = LOGIN_STATE;
export type LoginState =
  | { phase: typeof S.RECOVERY; network: SolanaNetwork }
  | { phase: typeof S.CODE; code: string }
  | { phase: typeof S.LINK; accountId: string }
  | {
      phase: typeof S.ACTIVE;
      accountId: string;
      expiresAt: number;
      welcome?: Welcome;
      useUsdc?: boolean;
    }
  | {
      phase: Exclude<
        (typeof S)[keyof typeof S],
        typeof S.CODE | typeof S.LINK | typeof S.ACTIVE | typeof S.RECOVERY
      >;
    };
export const LOGIN_WORKER = 'desktop-login';
export function parseLoginState(value: unknown): LoginState {
  if (value && typeof value === 'object' && 'phase' in value) {
    const { phase } = value;
    switch (phase) {
      case S.RECOVERY:
        if (
          'network' in value &&
          (value.network === SOLANA_NETWORKS.MAINNET ||
            value.network === SOLANA_NETWORKS.DEVNET)
        )
          return { phase, network: value.network };
        break;
      case S.CODE:
        if (
          'code' in value &&
          typeof value.code === 'string' &&
          /^[A-Z0-9]{4}-[A-Z0-9]{4}$/u.test(value.code)
        )
          return { phase, code: value.code };
        break;
      case S.ACTIVE:
      case S.LINK:
        if (
          'accountId' in value &&
          typeof value.accountId === 'string' &&
          /^[1-9][0-9]{0,19}$/u.test(value.accountId)
        ) {
          const { accountId } = value;
          if (phase === S.LINK) return { phase, accountId };
          if (
            'expiresAt' in value &&
            typeof value.expiresAt === 'number' &&
            Number.isSafeInteger(value.expiresAt)
          )
            return {
              phase,
              accountId,
              expiresAt: value.expiresAt,
              ...('useUsdc' in value &&
                typeof value.useUsdc === 'boolean' && {
                  useUsdc: value.useUsdc,
                }),
              ...('welcome' in value && {
                welcome: parseWelcome(value.welcome),
              }),
            };
        }
        break;
      case S.CHECK:
      case S.OUT:
      case S.WAIT:
      case S.FAILED:
      case S.MISMATCH:
      case S.ENDING:
      case S.REVOKE_FAILED:
        return { phase };
    }
  }
  throw new Error('Invalid desktop login state.');
}

export const RECOVERY_ENV = 'GYBLOS_DESKTOP_RECOVERY_ONLY';

export const WELCOME_OFFER = {
  valueUsdMicros: 5_000_000,
  grantTtlDays: 30,
} as const;

export const WELCOME_STATUS = {
  ELIGIBLE: 'eligible',
  GRANTED: 'granted',
  YOUNG: 'young',
  FULL: 'full',
  EXPIRED: 'expired',
  OTHER: 'other',
  UNAVAILABLE: 'unavailable',
} as const;
const W = WELCOME_STATUS;
export type Welcome =
  | { status: typeof W.GRANTED; valueUsdMicros: number; expiresAt: number }
  | { status: Exclude<(typeof W)[keyof typeof W], typeof W.GRANTED> };
export function parseWelcome(input: unknown): Welcome {
  if (input && typeof input === 'object' && 'status' in input) {
    const { status } = input;
    switch (status) {
      case W.GRANTED:
        if (
          'valueUsdMicros' in input &&
          typeof input.valueUsdMicros === 'number' &&
          Number.isSafeInteger(input.valueUsdMicros) &&
          input.valueUsdMicros >= 0 &&
          input.valueUsdMicros <= 10000000 &&
          'expiresAt' in input &&
          typeof input.expiresAt === 'number' &&
          Number.isSafeInteger(input.expiresAt) &&
          input.expiresAt > 0 &&
          input.expiresAt <= 8640000000000000
        )
          return {
            status,
            valueUsdMicros: input.valueUsdMicros,
            expiresAt: input.expiresAt,
          };
        break;
      case W.ELIGIBLE:
      case W.YOUNG:
      case W.FULL:
      case W.EXPIRED:
      case W.OTHER:
        return { status };
    }
  }
  return { status: W.UNAVAILABLE };
}
export const WELCOME_GRANT_PUBLIC_KEY =
  'BNTpwPzpFZAPg6d7Z7qefYBDfszjRLR9wunoynr7aac6';
export const WELCOME_NODES = [
  {
    id: 'qwen3.8-flash',
    model: 'Qwen3.8 Flash',
    node: '3b3974a0d8eb07ef032b4b97f2b50ca3e7860e4bb8fc85270cfb0fbf848c19c9',
  },
  {
    id: 'deepseek-v4.1-flash-1214',
    model: 'DeepSeek V4.1 Flash 1214',
    node: '0829784ed818ce2874460881e32bfb05ef70e2245c08229b36c66a6f05e76b7f',
  },
  {
    id: 'qwen4-35b-a3b',
    model: 'Qwen4 35B A3B',
    node: '7eb0d7b64e283fd12c9bdbb50ddfba0a525d1405cb26d1cdaefab8ee3f897503',
  },
  {
    id: 'glm-5.2',
    model: 'GLM 5.2',
    node: '2392def8abc49f6b5eab05991d6f25cd978b1c0dc39b4645631611a7e8299dfe',
  },
  {
    id: 'deepseek-v4-pro-0813',
    model: 'DeepSeek V4 Pro 0813',
    node: '2392def8abc49f6b5eab05991d6f25cd978b1c0dc39b4645631611a7e8299dfe',
  },
] as const;
