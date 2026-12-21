import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import type { ConfirmKeyCharge } from '@gyblos/node/buyer-api-keys';
import { reviewPayment } from '@gyblos/node/buyer-payment-review';
import {
  declinedKeyCharge,
  finalizedKeyCharge,
  historicalSettlementReader,
  inspectBatchPool,
} from '@gyblos/payments-upto/batch-session';

import type { KeyExpiryLookup } from './api-key-follow-up';
import type { BuyerExecutionFactory } from './free-startup';
import type { BuyerStartupOptions } from './session-requirements';

export function keyProof(
  context: Parameters<BuyerExecutionFactory>[0],
  options: BuyerStartupOptions,
  reconcile?: (signal: AbortSignal) => Promise<unknown>,
  release?: (signal: AbortSignal) => Promise<unknown>,
): ConfirmKeyCharge {
  const historicalSettlement = historicalSettlementReader();
  return async (ref, scope, deadline) => {
    const pool = batchPoolPathsIn(process.env);
    const entries = await inspectBatchPool(pool, { includeLegacy: false });
    const slot = entries.find(
      (entry) => entry.terms.sellerNodeId === ref.sellerNodeId,
    );
    const paths =
      slot && !slot.legacy
        ? batchPoolChannelPaths(pool, ref.sellerNodeId)
        : pool.legacy;
    const buyerNodeId = context.endpoint.id().toString();
    return reviewPayment(async (signal) => {
      await release?.(signal).catch(() => undefined);
      const declined = await declinedKeyCharge(paths, ref, scope, buyerNodeId);
      if (declined !== undefined) return declined;
      const charge = await finalizedKeyCharge(
        paths,
        ref,
        scope,
        buyerNodeId,
        (terms, channelId) =>
          options.observeSettlement
            ? options.observeSettlement(channelId, signal)
            : historicalSettlement(
                {
                  paths,
                  terms,
                  rpcUrl: context.role.rpcUrl,
                },
                channelId,
                signal,
              ),
      );
      if (charge !== undefined) await reconcile?.(signal);
      return charge;
    }, deadline);
  };
}
export function keyReviewUntil(): KeyExpiryLookup {
  return async () => {
    const entries = await inspectBatchPool(batchPoolPathsIn(process.env));
    return (ref) => {
      const rows = entries.filter(
        (entry) => entry.terms.sellerNodeId === ref.sellerNodeId,
      );
      return (rows.find((entry) => !entry.legacy) ?? rows[0])?.terms.expiresAt;
    };
  };
}
