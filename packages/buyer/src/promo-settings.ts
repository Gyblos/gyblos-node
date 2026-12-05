import { ROLE_FILES, rolePathIn, type HomeEnvironment } from '@gyblos/config';
import { checkBuyerInit } from '@gyblos/node/buyer-init';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  parsePromoCodeToken,
  verifyPromoCode,
  type PromoCodePayload,
} from '@gyblos/protocol/promo-code';
import {
  acquireProcessLock,
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { BUYER_SELECTION } from './constants';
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
  const { path, exists } = await checkBuyerInit(environment);
  if (!exists) throw new PromoSettingsError('Run `gyblos buyer init` first.');
  const lock = await acquireProcessLock(
    rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.buyerInitLock),
  );
  try {
    const data = await readPrivateFile(path, BUYER_SELECTION.maxConfigBytes);
    if (!data) throw new PromoSettingsError('Missing buyer settings.');
    const next = withPromoCode(JSON.parse(data), code);
    await lock.verify();
    await writePrivateFile(
      path,
      `${JSON.stringify(next, null, 2)}\n`,
      BUYER_SELECTION.maxConfigBytes,
    );
  } finally {
    await lock.release();
  }
}

export async function readPromoCode(
  environment: HomeEnvironment,
): Promise<string | null> {
  const { path, exists } = await checkBuyerInit(environment);
  if (!exists) return null;
  const data = await readPrivateFile(path, BUYER_SELECTION.maxConfigBytes);
  if (!data) return null;
  return parseBuyerSelectionConfig(JSON.parse(data)).promoCode ?? null;
}

export async function promoStatus(environment: HomeEnvironment): Promise<{
  code: string;
  discountBps: number;
  expiresAt: number;
} | null> {
  const code = await readPromoCode(environment);
  if (code === null) return null;
  try {
    const payload = parsePromoCodeToken(code).payload;
    return {
      code,
      discountBps: payload.discountBps,
      expiresAt: payload.expiresAt,
    };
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
