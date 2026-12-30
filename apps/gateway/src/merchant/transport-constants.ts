import { ERRORS, LIMITS } from '../constants';

export const MERCHANT_PATHS = {
  OPEN: '/v1/merchant/open',
  RESERVE: '/v1/merchant/reserve',
  EXECUTE: '/v1/merchant/execute',
  FINISH: '/v1/merchant/finish',
  APPROVE: '/v1/merchant/approve',
  SNAPSHOT: '/v1/merchant/snapshot',
  CLOSE: '/v1/merchant/close',
} as const;
export type MerchantPath = (typeof MERCHANT_PATHS)[keyof typeof MERCHANT_PATHS];
export const REQUEST_BYTES = LIMITS.body + LIMITS.console;
export const MAX_PORT = 65535;

export function merchantPath(value: unknown): value is MerchantPath {
  return Object.values(MERCHANT_PATHS).some((path) => path === value);
}

export function checkToken(token: string) {
  if (
    typeof token !== 'string' ||
    token.length < LIMITS.secret ||
    token.length > LIMITS.connectionKeyMax ||
    !/^[A-Za-z0-9._~+/-]+=*$/.test(token)
  )
    throw Error(ERRORS.CONFIG);
}

export function contentType(value: string | undefined | null) {
  return value?.split(';', 1)[0]?.trim().toLowerCase();
}
