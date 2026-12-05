import { canonicalJson } from './canonical';
import { PROMO_CODE, PROMO_CODE_CODES, type PromoCodeCode } from './constants';
import {
  controlAddress,
  ControlError,
  controlHex,
  controlInteger,
  controlObject,
  controlText,
} from './control-validation';
import { publicAddressBytes } from './public-validation';
import { sign, verify, type Signer } from './signing';

export interface PromoCodePayload {
  version: typeof PROMO_CODE.version;
  owner: string;
  nonce: string;
  expiresAt: number;
  discountBps: number;
}
export interface ParsedPromoCodeToken {
  payload: PromoCodePayload;
  signature: string;
}
export class PromoCodeError extends Error {
  constructor(readonly code: PromoCodeCode) {
    super(code);
    this.name = 'PromoCodeError';
  }
}
function promoFail(code: PromoCodeCode): never {
  throw new PromoCodeError(code);
}
function boundary<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    if (error instanceof PromoCodeError) throw error;
    if (
      error instanceof ControlError ||
      error instanceof SyntaxError ||
      error instanceof TypeError
    )
      return promoFail(PROMO_CODE_CODES.INVALID);
    throw error;
  }
}
export function parsePromoCodePayload(value: unknown): PromoCodePayload {
  return boundary(() => {
    const row = controlObject(value, [
      'version',
      'owner',
      'nonce',
      'expiresAt',
      'discountBps',
    ]);
    if (row.version !== PROMO_CODE.version)
      return promoFail(PROMO_CODE_CODES.INVALID);
    return {
      version: PROMO_CODE.version,
      owner: controlAddress(row.owner),
      nonce: controlHex(row.nonce, PROMO_CODE.nonceBytes),
      expiresAt: controlInteger(row.expiresAt, 1),
      discountBps: controlInteger(
        row.discountBps,
        1,
        PROMO_CODE.maxDiscountBps,
      ),
    };
  });
}
function base64Encode(bytes: Readonly<Uint8Array>): string {
  return btoa(String.fromCharCode(...bytes));
}
function base64Decode(value: string): Uint8Array<ArrayBuffer> {
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = Uint8Array.from(atob(value), (character) =>
      character.charCodeAt(0),
    );
  } catch {
    return promoFail(PROMO_CODE_CODES.INVALID);
  }
  if (base64Encode(bytes) !== value) return promoFail(PROMO_CODE_CODES.INVALID);
  return bytes;
}
export function parsePromoCodeToken(value: unknown): ParsedPromoCodeToken {
  return boundary(() => {
    const text = controlText(value, PROMO_CODE.maxTokenCharacters);
    const parts = text.split('.');
    if (parts.length !== PROMO_CODE.segments || parts[0] !== PROMO_CODE.prefix)
      return promoFail(PROMO_CODE_CODES.INVALID);
    const payload = parsePromoCodePayload(
      JSON.parse(new TextDecoder().decode(base64Decode(parts[1]!))),
    );
    const signatureBytes = base64Decode(parts[2]!);
    if (signatureBytes.length !== PROMO_CODE.signatureBytes)
      return promoFail(PROMO_CODE_CODES.INVALID);
    return { payload, signature: parts[2]! };
  });
}
export async function signPromoCode(
  value: unknown,
  signer: Signer,
): Promise<string> {
  const payload = parsePromoCodePayload(value);
  const signature = Uint8Array.from(
    await sign(PROMO_CODE.domain, payload, signer),
  );
  if (
    signature.length !== PROMO_CODE.signatureBytes ||
    !(await verify(
      PROMO_CODE.domain,
      payload,
      publicAddressBytes(payload.owner),
      signature,
    ))
  )
    return promoFail(PROMO_CODE_CODES.SIGNATURE);
  return [
    PROMO_CODE.prefix,
    base64Encode(new TextEncoder().encode(canonicalJson(payload))),
    base64Encode(signature),
  ].join('.');
}
export async function verifyPromoCode(
  value: unknown,
  owner: string,
  now: number,
): Promise<PromoCodePayload> {
  const { payload, signature } = parsePromoCodeToken(value);
  if (payload.owner !== boundary(() => controlAddress(owner)))
    return promoFail(PROMO_CODE_CODES.OWNER);
  const signatureBytes = base64Decode(signature);
  if (
    !(await verify(
      PROMO_CODE.domain,
      payload,
      publicAddressBytes(payload.owner),
      signatureBytes,
    ).catch(() => false))
  )
    return promoFail(PROMO_CODE_CODES.SIGNATURE);
  controlInteger(now);
  if (payload.expiresAt <= now) return promoFail(PROMO_CODE_CODES.EXPIRED);
  return payload;
}
