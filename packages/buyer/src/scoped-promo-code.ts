import { verifyPromoCode } from '@gyblos/protocol/promo-code';

export async function scopedPromoCode(
  code: string | undefined,
  owner: string,
  now: number,
): Promise<string | undefined> {
  if (code === undefined) return undefined;
  try {
    await verifyPromoCode(code, owner, now);
    return code;
  } catch {
    return undefined;
  }
}
