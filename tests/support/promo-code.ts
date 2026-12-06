import { createSignableMessage, generateKeyPairSigner } from '@solana/kit';

import { PROMO_CODE } from '@gyblos/protocol/constants';
import { signPromoCode } from '@gyblos/protocol/promo-code';
import type { Signer } from '@gyblos/protocol/signing';

export const PROMO_NOW = 1_800_000_000_000;
export const PROMO_EXPIRY = PROMO_NOW + 60_000;

export async function signerFor() {
  const key = await generateKeyPairSigner();
  const signer: Signer = async (bytes) => {
    const signatures = await key.signMessages([createSignableMessage(bytes)]);
    return signatures[0]![key.address]!;
  };
  return { key, signer };
}

export function makeCode(
  signer: Signer,
  owner: string,
  discountBps: number = PROMO_CODE.maxDiscountBps,
  expiresAt: number = PROMO_EXPIRY,
) {
  return signPromoCode(
    {
      version: PROMO_CODE.version,
      owner,
      nonce: 'ef'.repeat(PROMO_CODE.nonceBytes),
      expiresAt,
      discountBps,
    },
    signer,
  );
}
