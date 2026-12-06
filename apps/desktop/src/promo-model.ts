import { PROMO_CODE } from '@gyblos/protocol/constants';
import { controlObject } from '@gyblos/protocol/control-validation';
import { parsePromoCodeToken } from '@gyblos/protocol/promo-code';

export const DESKTOP_PROMO = {
  STATUS_CHANNEL: 'desktop:promo-status',
  SET_CHANNEL: 'desktop:promo-set',
  SETTLE_MS: 30000,
  MAX_OUTPUT_BYTES: 8192,
} as const;
export const PROMO_REASON = {
  NOT_INITIALIZED: 'not-initialized',
  REJECTED: 'rejected',
  UNAVAILABLE: 'unavailable',
} as const;
export type PromoReason = (typeof PROMO_REASON)[keyof typeof PROMO_REASON];
export type PromoState = {
  saved: boolean;
  discountBps: number;
  expiresAt: number;
  expired: boolean;
};
export type PromoOutcome =
  { ok: true; state: PromoState } | { ok: false; reason: PromoReason };
export type PromoRequest = { code: string | null };
type PromoTerms = { discountBps: number; expiresAt: number };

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

export function promoState(terms: PromoTerms | null, now: number): PromoState {
  const expiresAt = terms === null ? 0 : (boundedExpiry(terms.expiresAt) ?? 0);
  return {
    saved: terms !== null,
    discountBps: terms === null ? 0 : (boundedBps(terms.discountBps) ?? 0),
    expiresAt,
    expired: expiresAt > 0 && expiresAt <= now,
  };
}

export function parsePromoTerms(
  value: unknown,
): { discountBps: number; expiresAt: number } | null {
  try {
    const row = controlObject(value, ['terms']);
    if (row.terms === null) return null;
    const terms = controlObject(row.terms, ['discountBps', 'expiresAt']);
    const discountBps = boundedBps(terms.discountBps);
    const expiresAt = boundedExpiry(terms.expiresAt);
    if (discountBps === null || expiresAt === null) return null;
    return { discountBps, expiresAt };
  } catch {
    return null;
  }
}

export function parsePromoState(value: unknown): PromoState | null {
  try {
    const row = controlObject(value, [
      'saved',
      'discountBps',
      'expiresAt',
      'expired',
    ]);
    const discountBps = boundedBps(row.discountBps);
    const expiresAt = boundedExpiry(row.expiresAt);
    if (
      typeof row.saved !== 'boolean' ||
      typeof row.expired !== 'boolean' ||
      discountBps === null ||
      expiresAt === null
    )
      return null;
    return { saved: row.saved, discountBps, expiresAt, expired: row.expired };
  } catch {
    return null;
  }
}

export function parsePromoOutcome(value: unknown): PromoOutcome | null {
  const saved = exact(value, ['ok', 'state']);
  if (saved?.ok === true) {
    const state = parsePromoState(saved.state);
    return state === null ? null : { ok: true, state };
  }
  const failed = exact(value, ['ok', 'reason']);
  if (failed?.ok !== false) return null;
  const reason = Object.values(PROMO_REASON).find(
    (candidate) => candidate === failed.reason,
  );
  return reason === undefined ? null : { ok: false, reason };
}
function exact(value: unknown, keys: string[]) {
  try {
    return controlObject(value, keys);
  } catch {
    return undefined;
  }
}
export function parsePromoRequest(value: unknown): PromoRequest | null {
  try {
    const row = controlObject(value, ['code']);
    if (row.code === null) return { code: null };
    if (typeof row.code !== 'string') return null;
    const code = row.code.trim();
    parsePromoCodeToken(code);
    return { code };
  } catch {
    return null;
  }
}

export function promoDiscount(state: PromoState): string {
  if (!state.saved) return 'None';
  if (state.expired) return 'Expired';
  if (state.discountBps >= PROMO_CODE.maxDiscountBps) return 'Free';
  if (state.discountBps <= 0) return 'Active';
  const percent = (state.discountBps / 100)
    .toFixed(2)
    .replace(/0+$/, '')
    .replace(/\.$/, '');
  return '-' + percent + '%';
}

export function promoExpiry(state: PromoState): string | null {
  if (!state.saved || state.expiresAt <= 0) return null;
  const date = new Date(state.expiresAt);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

declare global {
  interface Window {
    desktopPromo?: {
      status(): Promise<PromoState | null>;
      set(request: PromoRequest): Promise<PromoOutcome | null>;
    };
  }
}
