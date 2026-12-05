import { CONTROL_CODES, PROMO_CODE } from '@gyblos/protocol/constants';
import type {
  PublicModelV2,
  TokenPricesV2,
} from '@gyblos/protocol/control-types';
import {
  controlFail,
  controlHex,
  controlInteger,
  controlObject,
} from '@gyblos/protocol/control-validation';
import {
  PromoCodeError,
  verifyPromoCode,
  type PromoCodePayload,
} from '@gyblos/protocol/promo-code';

export function discountPricesV2(
  prices: TokenPricesV2,
  discountBps: number,
): TokenPricesV2 {
  const scale = BigInt(PROMO_CODE.maxDiscountBps - discountBps);
  const base = BigInt(PROMO_CODE.maxDiscountBps);
  const discounted = (price: string) =>
    String((BigInt(price) * scale + base - 1n) / base);
  return {
    inputAtomicPerMtok: discounted(prices.inputAtomicPerMtok),
    outputAtomicPerMtok: discounted(prices.outputAtomicPerMtok),
  };
}

export function tokenPricesOf(model: PublicModelV2): TokenPricesV2 {
  return {
    inputAtomicPerMtok: model.pricing.inputAtomicPerMtok,
    outputAtomicPerMtok: model.pricing.outputAtomicPerMtok,
  };
}

type Redemption = string | { buyerNodeId: string; expiresAt: number };

export interface PromoRedemptions {
  redeem(
    nonce: string,
    buyerNodeId: string,
    expiresAt: number,
    allowed?: () => boolean,
  ): boolean | Promise<boolean>;
}

export class PromoRedemptionLedger {
  private readonly redeemed = new Map<string, Redemption>();
  redeem(
    nonce: string,
    buyerNodeId: string,
    expiresAt: number,
    allowed?: () => boolean,
  ): boolean {
    if (allowed?.() === false) return false;
    const key = controlHex(nonce, PROMO_CODE.nonceBytes);
    const peer = controlHex(buyerNodeId);
    const expiry = controlInteger(expiresAt, 1);
    const held = this.bound(key);
    if (held !== undefined && held !== peer) return false;
    this.redeemed.set(key, { buyerNodeId: peer, expiresAt: expiry });
    return true;
  }
  bound(nonce: string): string | undefined {
    const row = this.redeemed.get(controlHex(nonce, PROMO_CODE.nonceBytes));
    return typeof row === 'string' ? row : row?.buyerNodeId;
  }
  snapshot(): Record<string, Redemption> {
    return Object.fromEntries(this.redeemed);
  }
  static restore(rows: unknown, now: number): PromoRedemptionLedger {
    const ledger = new PromoRedemptionLedger();
    if (rows === undefined) return ledger;
    if (!rows || typeof rows !== 'object' || Array.isArray(rows))
      return controlFail();
    for (const [nonce, row] of Object.entries(rows)) {
      const key = controlHex(nonce, PROMO_CODE.nonceBytes);
      if (typeof row === 'string') {
        ledger.redeemed.set(key, controlHex(row));
      } else {
        const entry = controlObject(row, ['buyerNodeId', 'expiresAt']);
        const expiresAt = controlInteger(entry.expiresAt, 1);
        const buyerNodeId = controlHex(entry.buyerNodeId);
        if (expiresAt > now)
          ledger.redeemed.set(key, { buyerNodeId, expiresAt });
      }
    }
    return ledger;
  }
}

export async function verifyPromoDiscount(
  promoCode: string,
  owner: string,
  now: number,
): Promise<PromoCodePayload> {
  try {
    return await verifyPromoCode(promoCode, owner, now);
  } catch (error) {
    if (error instanceof PromoCodeError)
      return controlFail(
        error.code === CONTROL_CODES.INVALID_PROMO
          ? CONTROL_CODES.INVALID_PROMO
          : CONTROL_CODES.POLICY,
      );
    throw error;
  }
}
