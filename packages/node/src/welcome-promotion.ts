import { MAINNET, type HomeEnvironment } from '@gyblos/config';
import {
  WELCOME_GRANT_PUBLIC_KEY,
  WELCOME_NODES,
} from '@gyblos/config/desktop-login';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import type { Signer } from '@gyblos/protocol/signing';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { DOCTOR_CHECKS, DOCTOR_CODES, DOCTOR_STATUS } from './constants';
import { createPromotionBudget } from './promotion-budget';
import type { RoleConfig } from './roles';
import type { SellerCatalogOffer } from './seller-offer';
import type { SellerSettings } from './seller-settings';

export interface WelcomeOffer {
  seller: WelcomeSeller;
  prices: TokenPricesV2;
  promotionBudgetUsdMicros: number;
}

export interface WelcomeSeller {
  origin: string;
  grantKey: string;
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

const isDesignated = (
  network: string,
  node: string,
  environment: HomeEnvironment,
) =>
  network === MAINNET &&
  environment.GYBLOS_WELCOME_CREDIT === '1' &&
  WELCOME_NODES.some((row) => row.node === node);

export function creditsCheck(
  settings: Pick<SellerSettings, 'chain' | 'offers'> | undefined,
  role: Pick<RoleConfig, 'nodeId'> | undefined,
  environment: HomeEnvironment,
) {
  if (
    !settings ||
    !role ||
    !isDesignated(settings.chain.caip2, role.nodeId, environment) ||
    settings.offers.some(
      ({ offer }) =>
        promotionBudget({ nodes: WELCOME_NODES }, role.nodeId, offer) !==
        undefined,
    )
  )
    return [];
  return [
    {
      check: DOCTOR_CHECKS.CREDITS,
      status: DOCTOR_STATUS.WARN,
      code: DOCTOR_CODES.CREDITS_NOT_ACCEPTED,
    },
  ];
}

export function configuredWelcome(
  network: string,
  node: string,
  sign: Signer,
  diagnostics: DiagnosticSink,
): WelcomeSeller | undefined {
  if (!isDesignated(network, node, process.env)) return;
  return {
    origin: 'https://credits.gyblos.com',
    grantKey: WELCOME_GRANT_PUBLIC_KEY,
    nodes: WELCOME_NODES,
    sign,
    send: fetch,
    reserveBudget: createPromotionBudget(process.env, Date.now, diagnostics),
    diagnostics,
  };
}
