import { SOLANA_NETWORKS, type SolanaNetwork } from './network';

export const LOGIN_ACTION = {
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
  | { phase: typeof S.ACTIVE; accountId: string; expiresAt: number }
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
            return { phase, accountId, expiresAt: value.expiresAt };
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
