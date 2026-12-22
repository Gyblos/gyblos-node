import {
  PRICE_GUARD_VERDICTS,
  SELLER_SELECTION_CODES,
} from '@gyblos/core/constants';
import { priceGuard } from '@gyblos/core/price-guard';
import { SessionContextOverflow } from '@gyblos/core/session-input';
import { UnsentSessionPreflightError } from '@gyblos/node/batch-buyer';
import {
  buyerQuoteKind,
  type BuyerQuoteWinner,
} from '@gyblos/node/buyer-quote-execution';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import type { FreeClientError } from '@gyblos/transport-iroh/free-client';

import { BUYER_SELECTION, FREE_BUYER } from './constants';
import { AfterFreeDispatch } from './free-chat-error';
import { FreeSelectionFailure, unfitOutcome } from './free-execution';
import type { SelectionRoute } from './free-route';
import type { BuyerSelectionConfig } from './selection-config';
import { unaffordableSessionQuote } from './session-errors';

type Request = BuyerSelectionConfig['request'];

export function openDiscoveryRequest(
  request: Request,
  paidAuto?: boolean,
): Request {
  return paidAuto && request.maxAtomic !== '0'
    ? request
    : {
        ...request,
        maxAtomic: '0',
        priceCeilings: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
      };
}
export function automaticRequest(
  { discovery, sellers }: Pick<BuyerSelectionConfig, 'discovery' | 'sellers'>,
  request: Request,
): Request {
  return discovery?.paidAuto || (discovery?.open && !sellers.length)
    ? openDiscoveryRequest(request, discovery.paidAuto)
    : request;
}
export function automaticPoolRoute(
  config: Pick<BuyerSelectionConfig, 'discovery' | 'pinnedNodeId'>,
  route: SelectionRoute,
): SelectionRoute {
  const { pinnedNodeId } = route;
  const indexed = config.pinnedNodeId
    ? pinnedNodeId === config.pinnedNodeId
    : !pinnedNodeId || route.waitingFor === pinnedNodeId;
  return config.discovery?.paidAuto && indexed
    ? { ...route, open: true }
    : route;
}

export async function selectForSettledPartial<Winner>(
  request: Request,
  route: SelectionRoute | undefined,
  seller: string,
  excluded: ReadonlySet<string>,
  signal: AbortSignal,
  select: (request: Request, route?: SelectionRoute) => Promise<Winner>,
): Promise<Winner> {
  signal.throwIfAborted();
  if (
    (!route?.pinnedNodeId || route.pinnedNodeId === seller) &&
    !excluded.has(seller)
  ) {
    try {
      return await select(request, { ...route, pinnedNodeId: seller });
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof FreeSelectionFailure)) throw error;
    }
  }
  return select(openDiscoveryRequest(request), route);
}
export async function selectConfiguredThenOpen<Winner>(
  config: Pick<BuyerSelectionConfig, 'sellers' | 'discovery'>,
  request: Request,
  signal: AbortSignal,
  select: (request: Request, route?: { open: true }) => Promise<Winner>,
): Promise<Winner> {
  signal.throwIfAborted();
  const open = config.discovery?.open === true;
  if (config.sellers.length)
    try {
      const winner = await select(request);
      signal.throwIfAborted();
      return winner;
    } catch (error) {
      if (!open || signal.aborted || !(error instanceof FreeSelectionFailure))
        throw error;
    }
  if (!open)
    throw new FreeSelectionFailure({
      ok: false,
      code: SELLER_SELECTION_CODES.NO_CANDIDATES,
    });
  signal.throwIfAborted();
  const winner = await select(
    openDiscoveryRequest(request, config.discovery?.paidAuto),
    { open: true },
  );
  signal.throwIfAborted();
  return winner;
}

export async function selectAffordableAutoQuote<
  Winner extends BuyerQuoteWinner,
>(
  excluded: ReadonlySet<string>,
  signal: AbortSignal,
  select: (excluded: Set<string>) => Promise<Winner>,
  preflight: (quote: Winner['quote']) => Promise<void>,
  riseRefusal?: (winner: Winner) => Promise<Error | undefined>,
): Promise<Winner> {
  const skipped = new Set(excluded);
  let preflightFailure: Error | undefined;
  let riseFailure: Error | undefined;
  const terminalFailure = (failure: Error) =>
    riseFailure && unaffordableSessionQuote(failure) ? riseFailure : failure;
  for (;;) {
    signal.throwIfAborted();
    let winner: Winner;
    try {
      winner = await select(skipped);
    } catch (error) {
      signal.throwIfAborted();
      if (preflightFailure && error instanceof FreeSelectionFailure)
        throw Object.assign(terminalFailure(preflightFailure), {
          cause: error,
        });
      throw error;
    }
    signal.throwIfAborted();
    if (preflightFailure && skipped.has(winner.nodeId))
      throw terminalFailure(preflightFailure);
    if (buyerQuoteKind(winner.quote) === OFFER_PRICING_KINDS.FREE)
      return winner;
    try {
      await preflight(winner.quote);
      signal.throwIfAborted();
      return winner;
    } catch (error) {
      signal.throwIfAborted();
      if (
        !(error instanceof SessionContextOverflow) &&
        !unaffordableSessionQuote(error)
      )
        throw error;
      skipped.add(winner.nodeId);
      if (unaffordableSessionQuote(error))
        riseFailure = riseFailure ?? (await riseRefusal?.(winner));
      if (skipped.size - excluded.size >= BUYER_SELECTION.maxSellers)
        throw terminalFailure(error);
      preflightFailure = error;
    }
  }
}

export function affordableRouteSelect<
  Route,
  Input,
  Winner extends BuyerQuoteWinner,
>(
  select: (
    excluded: ReadonlySet<string>,
    signal: AbortSignal,
    route: Route,
  ) => Promise<Winner>,
  manager: {
    preflight: (
      quote: Winner['quote'],
      input: Input,
      signal: AbortSignal,
    ) => Promise<void>;
  },
  input: Input,
  riseRefusal?: (winner: Winner) => Promise<Error | undefined>,
  ceilings?: Request['priceCeilings'],
) {
  return (excluded: ReadonlySet<string>, signal: AbortSignal, route: Route) =>
    selectAffordableAutoQuote(
      excluded,
      signal,
      (skip) => select(skip, signal, route),
      (quote) => {
        if (
          ceilings &&
          priceGuard(ceilings, quote.offer.prices).verdict ===
            PRICE_GUARD_VERDICTS.RISE
        )
          throw new UnsentSessionPreflightError(
            PAID_EXECUTION_CODES.BUDGET_EXHAUSTED,
          );
        return manager.preflight(quote, input, signal);
      },
      riseRefusal,
    );
}

export function delegatedFreeResends(enabled: boolean) {
  let retries = 0;
  let pending = false;
  let failure: FreeClientError | undefined;
  return {
    request: (request: Request) =>
      failure ? openDiscoveryRequest(request) : request,
    failure: () => failure,
    takeFreeResend() {
      const allowed = pending;
      pending = false;
      return allowed;
    },
    selectionError(error: unknown, unfit = false) {
      if (!failure) return unfit ? unfitOutcome(error) : error;
      const outcome = unfitOutcome(error, failure);
      return outcome === failure ? failure : new AfterFreeDispatch(outcome);
    },
    get onResend() {
      if (!enabled || retries >= FREE_BUYER.maxResends) return undefined;
      return (error: FreeClientError) => {
        failure = error;
        pending = true;
        retries++;
      };
    },
  };
}
