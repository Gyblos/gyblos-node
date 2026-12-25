import {
  fallbackPriceCeilings,
  type BuyerRoutingPolicy,
} from '@gyblos/core/buyer-routing';
import {
  buyerQuoteKind,
  limitPrices,
} from '@gyblos/node/buyer-quote-execution';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';

import { executeApiKeyFree, type reserveApiKey } from './api-key-execution';
import { executeSelectedBuyerFree } from './free-execution';
import type { ChatResult } from './free-sse';
import type { BuyerExecutionFactory } from './free-startup';
import { unreachedSeller } from './free-turn';
import { fittedAnswer } from './input-size';
import type { delegatedFreeResends } from './quote-selection';
import type { makeManager } from './session-manager';

type Context = Parameters<BuyerExecutionFactory>[0];

export interface FreeSessionManager {
  checkInterruptedQuestion?: (
    input: FreeExecutionBuildInput,
    keyId: string | undefined,
    signal: AbortSignal,
  ) => Promise<unknown>;
  checkBeforeExternalExecution?: (sellerNodeId: string) => void;
}

export function freeSessionExecution(
  context: Pick<Context, 'dependencies'>,
  manager: FreeSessionManager,
  input: Parameters<Awaited<ReturnType<BuyerExecutionFactory>>['execute']>[0],
  permission: Parameters<typeof reserveApiKey>[0],
  onDelta: Parameters<Awaited<ReturnType<BuyerExecutionFactory>>['execute']>[2],
  onUnfit: () => void,
  retries: ReturnType<typeof delegatedFreeResends>,
  explicitFree: boolean,
): BuyerRoutePorts<ChatResult>['free'] {
  return async (winner, current, sending) => {
    if (!explicitFree)
      await manager.checkInterruptedQuestion?.(
        input,
        permission?.keyId,
        current,
      );
    return executeApiKeyFree(permission, winner.quote, current, () =>
      retries.lost.counted(() =>
        executeSelectedBuyerFree(
          input,
          context.dependencies,
          winner,
          current,
          onDelta,
          () => {
            manager.checkBeforeExternalExecution?.(winner.nodeId);
            sending?.();
          },
          onUnfit,
          retries.onResend,
          unreachedSeller,
          retries.onRefused,
        ),
      ),
    );
  };
}

export function returningFree(
  free: BuyerRoutePorts<ChatResult>['free'],
  select: BuyerRoutePorts<ChatResult>['select'],
  retries: ReturnType<typeof delegatedFreeResends>,
): BuyerRoutePorts<ChatResult>['free'] {
  return async (winner, current, sending) => {
    const result = await free(winner, current, sending);
    if (result || !retries.takeReturn()) return result;
    const next = await select(new Set(), current, {
      pinnedNodeId: winner.nodeId,
      priceCeilings: limitPrices(winner),
    }).catch(() => undefined);
    return next?.nodeId === winner.nodeId
      ? free(next, current, sending)
      : undefined;
  };
}

export function fittingSelect(
  select: BuyerRoutePorts<ChatResult>['select'],
  input: FreeExecutionBuildInput,
  onUnfit: () => void,
  policy: BuyerRoutingPolicy,
): BuyerRoutePorts<ChatResult>['select'] {
  return async (excluded, current, first) => {
    const skip = new Set(excluded);
    let route = first;
    for (;;) {
      const winner = await select(skip, current, route);
      if (
        skip.has(winner.nodeId) ||
        buyerQuoteKind(winner.quote) !== OFFER_PRICING_KINDS.FREE ||
        fittedAnswer(input, winner.quote.offer) !== undefined
      )
        return winner;
      onUnfit();
      skip.add(winner.nodeId);
      route = {
        ...route,
        priceCeilings:
          fallbackPriceCeilings(
            policy,
            limitPrices(winner),
            route.priceCeilings,
          ) ?? route.priceCeilings,
      };
    }
  };
}
