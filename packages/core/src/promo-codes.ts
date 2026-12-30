import { CONTROL_CODES, PROMO_CODE } from '@gyblos/protocol/constants';
import type {
  OfferQuery,
  PublicModelV2,
  TokenPricesV2,
} from '@gyblos/protocol/control-types';
import { controlFail, controlHex } from '@gyblos/protocol/control-validation';
import { cacheUsageEnabled } from '@gyblos/protocol/pricing-v2';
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
  const floor = (value: string) => (BigInt(value) * scale) / base;
  const discount = (value: string) => {
    if (discountBps >= PROMO_CODE.maxDiscountBps) return '0';
    const discounted = floor(value);
    return discounted === 0n && BigInt(value) > 0n ? '1' : String(discounted);
  };
  return {
    inputAtomicPerMtok: discount(prices.inputAtomicPerMtok),
    outputAtomicPerMtok: discount(prices.outputAtomicPerMtok),
    ...(prices.cachedInputAtomicPerMtok !== undefined && {
      cachedInputAtomicPerMtok: discount(prices.cachedInputAtomicPerMtok),
    }),
  };
}

export function tokenPricesOf(model: PublicModelV2): TokenPricesV2 {
  const { inputAtomicPerMtok, outputAtomicPerMtok } = model.pricing;
  return { inputAtomicPerMtok, outputAtomicPerMtok };
}

export function quotedPrices(
  model: PublicModelV2,
  agreed: { options?: readonly string[] },
  {
    cachedInputAtomicPerMtok: readRate,
  }: Pick<TokenPricesV2, 'cachedInputAtomicPerMtok'>,
  discountBps: number | undefined,
) {
  const prices = tokenPricesOf(model);
  if (cacheUsageEnabled(agreed) && readRate !== undefined)
    prices.cachedInputAtomicPerMtok = readRate;
  return discountBps === undefined
    ? prices
    : discountPricesV2(prices, discountBps);
}

export class PromoRedemptionLedger {
  private readonly redeemed = new Map<string, string>();
  private onRedeem: ((nonce: string, buyerNodeId: string) => void) | undefined;
  private poisoned = false;
  constructor(onRedeem?: (nonce: string, buyerNodeId: string) => void) {
    this.onRedeem = onRedeem;
  }
  setOnRedeem(handler: (nonce: string, buyerNodeId: string) => void) {
    this.onRedeem = handler;
  }
  poison() {
    this.poisoned = true;
  }
  redeem(nonce: string, buyerNodeId: string): boolean {
    const key = controlHex(nonce, PROMO_CODE.nonceBytes);
    const peer = controlHex(buyerNodeId);
    const held = this.redeemed.get(key);
    if (held !== undefined) return held === peer;
    if (this.poisoned) return false;
    this.redeemed.set(key, peer);
    this.onRedeem?.(key, peer);
    return true;
  }
  bound(nonce: string): string | undefined {
    return this.redeemed.get(controlHex(nonce, PROMO_CODE.nonceBytes));
  }
  snapshot(): Record<string, string> {
    return Object.fromEntries(this.redeemed);
  }
  static restore(rows: unknown): PromoRedemptionLedger {
    const ledger = new PromoRedemptionLedger();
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
  context: { owner: string },
  now: number,
): Promise<PromoCodePayload | undefined> {
  const promoCode = query.params.promoCode;
  if (promoCode === undefined) return undefined;
  return verifyPromoDiscount(promoCode, context.owner, now);
}

export function redeemPromoCode(
  payload: PromoCodePayload,
  buyerNodeId: string,
  ledger?: PromoRedemptionLedger,
): void {
  if (ledger && !ledger.redeem(payload.nonce, buyerNodeId))
    controlFail(CONTROL_CODES.POLICY);
}
