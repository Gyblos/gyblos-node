import { PROMO_CODE } from '@gyblos/protocol/constants';
import { controlObject } from '@gyblos/protocol/control-validation';

export const DESKTOP_PROMO = {
  STATUS_CHANNEL: 'desktop:promo-status',
  SET_CHANNEL: 'desktop:promo-set',
  SETTLE_MS: 30000,
  MAX_OUTPUT_BYTES: 8192,
} as const;

export type PromoState = {
  code: string | null;
  discountBps: number;
  expiresAt: number;
} | null;
export type PromoRequest = { code: string | null };

function boundedBps(value: unknown) {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= PROMO_CODE.maxDiscountBps
    ? value
    : null;
}
function boundedExpiry(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

export function promoState(
  code: string | null,
  payload: { discountBps: number; expiresAt: number } | null,
): PromoState {
  if (code === null) return { code: null, discountBps: 0, expiresAt: 0 };
  return {
    code,
    discountBps: boundedBps(payload?.discountBps) ?? 0,
    expiresAt: boundedExpiry(payload?.expiresAt) ?? 0,
  };
}

export function parsePromoState(value: unknown): PromoState {
  if (value === null) return null;
  try {
    const row = controlObject(value, ['code', 'discountBps', 'expiresAt']);
    const code =
      row.code === null
        ? null
        : typeof row.code === 'string' &&
            row.code.length <= PROMO_CODE.maxTokenCharacters
          ? row.code
          : undefined;
    const discountBps = boundedBps(row.discountBps);
    const expiresAt = boundedExpiry(row.expiresAt);
    if (code === undefined || discountBps === null || expiresAt === null)
      return null;
    return { code, discountBps, expiresAt };
  } catch {
    return null;
  }
}

export function parsePromoRequest(value: unknown): PromoRequest | null {
  try {
    const row = controlObject(value, ['code']);
    if (row.code === null) return { code: null };
    if (typeof row.code !== 'string') return null;
    const code = row.code.trim();
    if (!code || code.length > PROMO_CODE.maxTokenCharacters) return null;
    return { code };
  } catch {
    return null;
  }
}

declare global {
  interface Window {
    desktopPromo?: {
      status(): Promise<PromoState>;
      set(request: PromoRequest): Promise<PromoState>;
    };
  }
}
