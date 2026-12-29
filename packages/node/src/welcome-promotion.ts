import { MAINNET } from '@gyblos/config';
import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import type { Signer } from '@gyblos/protocol/signing';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { createPromotionBudget } from './promotion-budget';
import type { SellerCatalogOffer } from './seller-offer';

export interface WelcomeOffer {
  seller: WelcomeSeller;
  prices: TokenPricesV2;
  promotionBudgetUsdMicros: number;
}

export interface WelcomeSeller {
  origin: string;
  nodes: readonly { id: string; node: string }[];
  sign: Signer;
  send: typeof fetch;
  reserveBudget: ReturnType<typeof createPromotionBudget>;
  diagnostics?: DiagnosticSink;
}

export function promotionBudget(
  welcome: Pick<WelcomeSeller, 'nodes'> | undefined,
  nodeId: string,
  offer: SellerCatalogOffer,
): number | undefined {
  const budget = offer.promotionBudgetUsdMicros;
  if (
    offer.kind === OFFER_PRICING_KINDS.PAID &&
    budget !== undefined &&
    Number.isSafeInteger(budget) &&
    budget > 0 &&
    (offer.prices.inputAtomicPerMtok !== '0' ||
      offer.prices.outputAtomicPerMtok !== '0') &&
    welcome?.nodes.some(
      (row) => row.node === nodeId && row.id === offer.modelId,
    )
  )
    return budget;
}

export function configuredWelcome(
  network: string,
  node: string,
  sign: Signer,
  diagnostics: DiagnosticSink,
): WelcomeSeller | undefined {
  if (
    network !== MAINNET ||
    process.env.GYBLOS_WELCOME_CREDIT !== '1' ||
    !WELCOME_NODES.some((row) => row.node === node)
  )
    return;
  return {
    origin: 'https://credits.gyblos.com',
    nodes: WELCOME_NODES,
    sign,
    send: fetch,
    reserveBudget: createPromotionBudget(process.env, Date.now, diagnostics),
    diagnostics,
  };
}
