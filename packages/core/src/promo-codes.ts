import { CONTROL_CODES, PROMO_CODE } from '@gyblos/protocol/constants';
import type {
  OfferQuery,
  PublicModelV2,
  TokenPricesV2,
} from '@gyblos/protocol/control-types';
import { controlFail, controlHex } from '@gyblos/protocol/control-validation';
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
  return {
    inputAtomicPerMtok: String(
      (BigInt(prices.inputAtomicPerMtok) * scale) / base,
    ),
    outputAtomicPerMtok: String(
      (BigInt(prices.outputAtomicPerMtok) * scale) / base,
    ),
  };
}

export function tokenPricesOf(model: PublicModelV2): TokenPricesV2 {
  return {
    inputAtomicPerMtok: model.pricing.inputAtomicPerMtok,
    outputAtomicPerMtok: model.pricing.outputAtomicPerMtok,
  };
}

export class PromoRedemptionLedger {
  private readonly redeemed = new Map<string, string>();
  constructor(
    private readonly onRedeem?: (nonce: string, buyerNodeId: string) => void,
  ) {}
  redeem(nonce: string, buyerNodeId: string): boolean {
    const key = controlHex(nonce, PROMO_CODE.nonceBytes);
    const peer = controlHex(buyerNodeId);
    const held = this.redeemed.get(key);
    if (held === undefined) {
      this.redeemed.set(key, peer);
      this.onRedeem?.(key, peer);
      return true;
    }
    return held === peer;
  }
  bound(nonce: string): string | undefined {
    return this.redeemed.get(controlHex(nonce, PROMO_CODE.nonceBytes));
  }
  snapshot(): Record<string, string> {
    return Object.fromEntries(this.redeemed);
  }
  static restore(
    rows: unknown,
    onRedeem?: (nonce: string, buyerNodeId: string) => void,
  ): PromoRedemptionLedger {
    const ledger = new PromoRedemptionLedger(onRedeem);
    if (rows === null || typeof rows !== 'object' || Array.isArray(rows))
      return ledger;
    for (const [nonce, buyerNodeId] of Object.entries(rows)) {
      try {
        ledger.redeem(nonce, buyerNodeId);
      } catch {
        continue;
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
      return controlFail(CONTROL_CODES.POLICY);
    throw error;
  }
}

export async function promoDiscountBps(
  query: Pick<OfferQuery, 'params'>,
  context: { owner: string; promoLedger?: PromoRedemptionLedger },
  now: number,
): Promise<number | undefined> {
  const promoCode = query.params.promoCode;
  if (promoCode === undefined) return undefined;
  const payload = await verifyPromoDiscount(promoCode, context.owner, now);
  if (
    context.promoLedger &&
    !context.promoLedger.redeem(payload.nonce, query.params.buyerNodeId)
  )
    return controlFail(CONTROL_CODES.POLICY);
  return payload.discountBps;
}
