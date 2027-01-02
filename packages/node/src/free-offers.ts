// Free execution over the seller's warmed offers: one service per offer (its engine, meter, readiness
// and token caps), all on the seller's one ledger, behind the free router. An offer's service is built
// once, so its caps survive while it is listed, unlisted and listed again.
import type { FreeSellerLedger } from '@gyblos/core/free-admission';
import {
  OFFER_PRICING_KINDS,
  type EngineKind,
} from '@gyblos/protocol/constants';
import type { TelemetrySink } from '@gyblos/protocol/telemetry';

import { createSellerFreeExecution } from './free-execution';
import {
  createSellerFreeRouter,
  type FreeOffer,
  type FreeOfferService,
} from './free-router';
import type { SellerReceiptPublisher } from './receipt-seller';
import { listedPrices, type FreeSellerOffer } from './seller-offer';
import type { LiveSellerOffer } from './seller-offer-set';
import {
  promotionBudget,
  type WelcomeOffer,
  type WelcomeSeller,
} from './welcome-promotion';

export { createPromotionBudget } from './promotion-budget';

interface SellerFreeOffersOptions {
  welcome?: WelcomeSeller;
  requireBuyerAccess?: boolean;
  receipts?: {
    publisher: SellerReceiptPublisher;
    engineKind: (index: number) => EngineKind;
  };
  telemetry?: {
    sink: TelemetrySink;
    engineKind: (index: number) => EngineKind;
    now?: () => number;
  };
  owner: string;
  nodeId: string;
  now: () => number;
  // Created once per seller process: renewals never reset single use or the day's buyers.
  ledger: FreeSellerLedger;
}

type FreeLiveOffer = LiveSellerOffer & { offer: FreeSellerOffer };
const isFree = (live: LiveSellerOffer): live is FreeLiveOffer =>
  live.offer.kind === OFFER_PRICING_KINDS.FREE;

function freeTerms(live: LiveSellerOffer): FreeSellerOffer {
  return isFree(live)
    ? live.offer
    : {
        kind: OFFER_PRICING_KINDS.FREE,
        modelId: live.offer.modelId,
        reasoning: live.offer.reasoning,
        options: live.offer.options,
        caps: {
          maxOutputTokens: live.model.contextTokens,
          dailyTokenCap: Number.MAX_SAFE_INTEGER,
          perBuyerCap: Number.MAX_SAFE_INTEGER,
        },
      };
}

// Reads the free offers on every request, so an offer warmed later is served from then on; paid
// offers are served by the paid router.
export function createSellerFreeOffers(
  offers: () => readonly LiveSellerOffer[],
  options: SellerFreeOffersOptions,
): FreeOfferService {
  const services = new Map<number, FreeOffer & { budget?: number }>();
  const serve = (live: LiveSellerOffer, welcome?: WelcomeOffer) => {
    const held = services.get(live.index);
    if (held && held.budget === welcome?.promotionBudgetUsdMicros) return held;
    const created: FreeOffer = {
      selection: live.selection,
      service: createSellerFreeExecution({
        ...options,
        telemetry: options.telemetry
          ? {
              ...options.telemetry,
              engineKind: options.telemetry.engineKind(live.index),
            }
          : undefined,
        receipts:
          !welcome && options.receipts
            ? {
                publisher: options.receipts.publisher,
                engineKind: options.receipts.engineKind(live.index),
              }
            : undefined,
        offer: freeTerms(live),
        welcome,
        selection: live.selection,
        model: live.model,
        capabilities: live.capabilities,
        engine: live.engine,
        upstream: live.upstream,
        meter: live.meter,
        estimate: live.estimate,
        readiness: live.readiness,
        reserve: live.reserve,
      }),
    };
    services.set(live.index, {
      ...created,
      budget: welcome?.promotionBudgetUsdMicros,
    });
    return created;
  };
  return createSellerFreeRouter(
    () =>
      offers().flatMap((live) => {
        if (isFree(live)) return serve(live);
        const budget = promotionBudget(
          options.welcome,
          options.nodeId,
          live.offer,
        );
        if (
          !options.welcome ||
          budget === undefined ||
          live.selection.modelId !== live.offer.modelId
        )
          return [];
        return serve(live, {
          seller: options.welcome,
          prices: listedPrices(live.offer),
          promotionBudgetUsdMicros: budget,
        });
      }),
    options.requireBuyerAccess,
  );
}
