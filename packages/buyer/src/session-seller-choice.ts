// Restrict a single owner-authenticated chat to the verified seller and terms that were selected.
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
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
    inputAtomicPerMtok: choice.inputAtomicPerMtok,
    outputAtomicPerMtok: choice.outputAtomicPerMtok,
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
    offer.model.contextTokens !== choice.contextTokens ||
    offer.prices.inputAtomicPerMtok !== choice.inputAtomicPerMtok ||
    offer.prices.outputAtomicPerMtok !== choice.outputAtomicPerMtok
  )
    throw new UnsentSellerChoiceError(SESSION_CODES.BINDING);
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
    return pick(candidate, selectionRoute);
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
