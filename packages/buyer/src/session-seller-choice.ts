// Restrict a single owner-authenticated chat to the verified seller and terms that were selected.
import { PRICE_GUARD_VERDICTS } from '@gyblos/core/constants';
import {
  priceGuard,
  withinPinnedMargin,
  type PriceGuardResult,
} from '@gyblos/core/price-guard';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { primaryRelayUrl } from '@gyblos/transport-iroh/endpoint';

import type { FreeWinner } from './free-execution';
import type { SelectionRoute } from './free-route';
import type {
  FreeSelectionOptions,
  PreparedSelection,
  selectWinner,
} from './free-selection';
import { selectForSettledPartial } from './quote-selection';

export function prepareChosenSeller(
  prepared: PreparedSelection,
  choice: BuyerSellerChoice,
) {
  const { config } = prepared;
  if (config.request.maxAtomic === '0')
    throw new UnsentSellerChoiceError(SESSION_CODES.LIMIT);
  if (
    !prepared.identity ||
    !prepared.discovery ||
    !config.session ||
    choice.expiresAt <= Date.now() ||
    (config.pinnedNodeId && config.pinnedNodeId !== choice.nodeId)
  )
    throw new UnsentSellerChoiceError(SESSION_CODES.BINDING);
  const known = config.sellers.find(
    (seller) => seller.nodeId === choice.nodeId,
  );
  if (
    (known && known.owner !== choice.owner) ||
    (!known && !config.discovery?.open)
  )
    throw new UnsentSellerChoiceError(SESSION_CODES.UNVERIFIED);
  const seller = known ?? {
    owner: choice.owner,
    nodeId: choice.nodeId,
    relayUrl: primaryRelayUrl(),
    directAddresses: [],
    manualTrust: false,
  };
  return {
    seller,
    prepared: {
      ...prepared,
      config: { ...config, sellers: [seller], pinnedNodeId: seller.nodeId },
    },
  };
}
export function choiceCeilings(
  desktopChosenPrices: boolean | undefined,
  choice: BuyerSellerChoice | undefined,
): TokenPricesV2 | undefined {
  if (!desktopChosenPrices || !choice) return undefined;
  return {
    inputAtomicPerMtok: PUBLIC_RECORD_LIMITS.maxAtomic,
    outputAtomicPerMtok: PUBLIC_RECORD_LIMITS.maxAtomic,
  };
}
export function choiceLimits(
  options: { desktopChosenPrices?: boolean },
  choice: BuyerSellerChoice,
  route: { priceCeilings: TokenPricesV2 },
  request: { priceCeilings: TokenPricesV2 },
): TokenPricesV2 {
  return (
    choiceCeilings(options.desktopChosenPrices, choice) ??
    lowerCeilings(route.priceCeilings, request.priceCeilings)
  );
}
export function lowerCeilings(
  routeCeilings: TokenPricesV2,
  requestCeilings: TokenPricesV2,
): TokenPricesV2 {
  const lower = (route: string, request: string) =>
    BigInt(route) < BigInt(request) ? route : request;
  return {
    inputAtomicPerMtok: lower(
      routeCeilings.inputAtomicPerMtok,
      requestCeilings.inputAtomicPerMtok,
    ),
    outputAtomicPerMtok: lower(
      routeCeilings.outputAtomicPerMtok,
      requestCeilings.outputAtomicPerMtok,
    ),
  };
}
export function verifyChosenOffer(
  choice: BuyerSellerChoice,
  winner: FreeWinner,
) {
  const { offer } = winner.quote;
  if (
    choice.expiresAt <= Date.now() ||
    winner.nodeId !== choice.nodeId ||
    offer.nodeId !== choice.nodeId ||
    offer.owner !== choice.owner ||
    offer.selection.modelId !== choice.modelId ||
    offer.selection.variant !== choice.variant ||
    offer.selection.quantization !== choice.quantization ||
    offer.model.contextTokens !== choice.contextTokens
  )
    throw new UnsentSellerChoiceError(SESSION_CODES.BINDING);
  refusePriceRise(choice.nodeId, choice, offer.prices);
}

export function refusePriceRise(
  nodeId: string,
  listed: TokenPricesV2,
  live: TokenPricesV2,
  allowMargin = false,
): PriceGuardResult {
  const guard = priceGuard(
    {
      inputAtomicPerMtok: listed.inputAtomicPerMtok,
      outputAtomicPerMtok: listed.outputAtomicPerMtok,
    },
    {
      inputAtomicPerMtok: live.inputAtomicPerMtok,
      outputAtomicPerMtok: live.outputAtomicPerMtok,
    },
  );
  if (
    guard.verdict === PRICE_GUARD_VERDICTS.RISE &&
    !(allowMargin && withinPinnedMargin(guard))
  )
    throw new UnsentSellerChoiceError(
      SESSION_CODES.PRICE_CHANGED,
      nodeId,
      guard,
    );
  return guard;
}

type PreviousSeller = () => Promise<
  { nodeId: string; partial: boolean } | undefined
>;
async function selectForChannel<Winner>(
  config: PreparedSelection['config'],
  candidate: PreparedSelection['config']['request'],
  selectionRoute: SelectionRoute | undefined,
  previousSeller: PreviousSeller,
  excluded: ReadonlySet<string>,
  current: AbortSignal,
  pick: (
    request: PreparedSelection['config']['request'],
    route?: SelectionRoute,
  ) => Promise<Winner>,
) {
  if (!config.discovery?.paidAuto || candidate.maxAtomic === '0')
    return pick(
      candidate,
      candidate.maxAtomic === '0'
        ? { ...selectionRoute, open: true }
        : selectionRoute,
    );
  const previous = await previousSeller();
  if (previous?.partial)
    return selectForSettledPartial(
      candidate,
      {
        pinnedNodeId: config.pinnedNodeId,
        open: config.discovery.open,
        ...selectionRoute,
      },
      previous.nodeId,
      excluded,
      current,
      pick,
    );
  return pick(
    candidate,
    selectionRoute?.open && !selectionRoute.previousSeller
      ? { ...selectionRoute, previousSeller: previous?.nodeId }
      : selectionRoute,
  );
}

export function channelSelector(
  prepared: PreparedSelection,
  options: FreeSelectionOptions,
  excluded: ReadonlySet<string>,
  signal: AbortSignal,
  previousSeller: PreviousSeller,
  select: typeof selectWinner,
) {
  const pick = (
    request: PreparedSelection['config']['request'],
    route?: SelectionRoute,
  ) => select(prepared, options, excluded, signal, request, route);
  return (
    request: PreparedSelection['config']['request'],
    route?: SelectionRoute,
  ) =>
    selectForChannel(
      prepared.config,
      request,
      route,
      previousSeller,
      excluded,
      signal,
      pick,
    );
}
