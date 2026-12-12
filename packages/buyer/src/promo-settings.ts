import { ROLE_FILES, rolePathIn, type HomeEnvironment } from '@gyblos/config';
import { checkBuyerInit } from '@gyblos/node/buyer-init';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  parsePromoCodeToken,
  verifyPromoCode,
  type PromoCodePayload,
} from '@gyblos/protocol/promo-code';
import { acquireProcessLock } from '@gyblos/runtime/private-file';

import {
  readBuyerConfigDocument,
  writeBuyerConfigDocument,
} from './buyer-config-file';
import { BUYER_SETTINGS_MESSAGES } from './constants';
import { parseBuyerSelectionConfig } from './selection-config';

export class PromoSettingsError extends Error {}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new PromoSettingsError('Invalid buyer settings.');
  return Object.fromEntries(Object.entries(value));
}

function checkedCode(code: string): string {
  try {
    parsePromoCodeToken(code);
    return code;
  } catch {
    throw new PromoSettingsError('Invalid promo code.');
  }
}
export function withPromoCode(value: unknown, code: string | null) {
  parseBuyerSelectionConfig(value);
  if (code !== null) checkedCode(code);
  const next = record(value);
  if (code === null) delete next.promoCode;
  else next.promoCode = code;
  parseBuyerSelectionConfig(next);
  return next;
}

export async function setPromoCode(
  environment: HomeEnvironment,
  code: string | null,
) {
  if (code !== null) checkedCode(code);
  const { exists } = await checkBuyerInit(environment);
  if (!exists)
    throw new PromoSettingsError(BUYER_SETTINGS_MESSAGES.INIT_REQUIRED);
  const lock = await acquireProcessLock(
    rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.buyerInitLock),
  );
  try {
    const document = await readBuyerConfigDocument(environment, {
      removeRetired: true,
      validate: (value) => withPromoCode(value, code),
    });
    if (!document)
      throw new PromoSettingsError(BUYER_SETTINGS_MESSAGES.MISSING);
    const next = withPromoCode(document.value, code);
    await lock.verify();
    await writeBuyerConfigDocument(document.path, next);
    return document.removed;
  } finally {
    await lock.release();
  }
}

async function readPromoCode(
  environment: HomeEnvironment,
): Promise<string | null> {
  const document = await readBuyerConfigDocument(environment);
  if (!document) return null;
  return parseBuyerSelectionConfig(document.value).promoCode ?? null;
}

export async function promoTerms(environment: HomeEnvironment): Promise<{
  discountBps: number;
  expiresAt: number;
} | null> {
  try {
    const code = await readPromoCode(environment);
    if (code === null) return null;
    const payload = parsePromoCodeToken(code).payload;
    return { discountBps: payload.discountBps, expiresAt: payload.expiresAt };
  } catch {
    return null;
  }
}

export async function inspectPromoCode(
  code: string,
  owner: string,
  now: number,
): Promise<PromoCodePayload | undefined> {
  try {
    return await verifyPromoCode(code, owner, now);
  } catch {
    return undefined;
  }
}
