import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
  type BatchPoolPaths,
} from '@gyblos/config/home-payments';
import type { ConfirmKeyCharge } from '@gyblos/node/buyer-api-keys';
import { reviewPayment } from '@gyblos/node/buyer-payment-review';
import {
  acceptedKeyCharge,
  declinedKeyCharge,
  finalizedKeyCharge,
  historicalSettlementReader,
  inspectBatchPool,
  inspectBatchSession,
  unrecordedKeyCharge,
} from '@gyblos/payments-upto/batch-session';

import {
  KeyReviewFollowUp,
  type KeyPoolLookup,
  type SellerReconcile,
} from './api-key-follow-up';
import type { BuyerExecutionFactory } from './free-startup';
import type { BuyerStartupOptions } from './session-requirements';

async function hasChannel(pool: BatchPoolPaths, sellerNodeId: string) {
  const paths = batchPoolChannelPaths(pool, sellerNodeId);
  return (await inspectBatchSession(paths)) !== undefined;
}
function keyProof(
  context: Parameters<BuyerExecutionFactory>[0],
  options: BuyerStartupOptions,
  reconcile?: SellerReconcile,
  release?: SellerReconcile,
  followUp?: Pick<KeyReviewFollowUp, 'followProven'>,
): ConfirmKeyCharge {
  const historicalSettlement = historicalSettlementReader();
  return async (ref, scope, deadline, earlierRun) => {
    const pool = batchPoolPathsIn(process.env);
    const entries = await inspectBatchPool(pool, { includeLegacy: false });
    const slot = entries.find(
      (entry) => entry.terms.sellerNodeId === ref.sellerNodeId,
    );
    const inChannel = slot
      ? !slot.legacy
      : await hasChannel(pool, ref.sellerNodeId);
    const paths = inChannel
      ? batchPoolChannelPaths(pool, ref.sellerNodeId)
      : pool.legacy;
    const buyerNodeId = context.endpoint.id().toString();
    const accepted = async () => {
      const paid = await acceptedKeyCharge(paths, ref, scope, buyerNodeId);
      if (paid) followUp?.followProven(ref.sellerNodeId, ref.requestId);
      return paid;
    };
    return reviewPayment(async (signal) => {
      const paid = await accepted();
      if (paid) return paid;
      await release?.(signal, ref.sellerNodeId).catch(() => undefined);
      const recovered = await accepted();
      if (recovered) return recovered;
      const declined = await declinedKeyCharge(paths, ref, scope, buyerNodeId);
      if (declined !== undefined) return declined;
      const unrecorded = earlierRun
        ? await unrecordedKeyCharge(pool, ref)
        : undefined;
      if (unrecorded) return unrecorded;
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
      if (charge === undefined) return undefined;
      await reconcile?.(signal, ref.sellerNodeId);
      followUp?.followProven(ref.sellerNodeId, ref.requestId);
      return charge;
    }, deadline);
  };
}
export function keyCharges(
  context: Parameters<BuyerExecutionFactory>[0],
  options: BuyerStartupOptions,
  renewal: boolean,
  reconcile: SellerReconcile,
) {
  const keyFollowUp = new KeyReviewFollowUp(keyPoolRows(), reconcile);
  return {
    confirmKeyCharge: keyProof(
      context,
      options,
      renewal ? reconcile : undefined,
      reconcile,
      keyFollowUp,
    ),
    keyFollowUp,
  };
}
function keyPoolRows(): KeyPoolLookup {
  return async () => {
    const entries = await inspectBatchPool(batchPoolPathsIn(process.env));
    return (sellerNodeId) => {
      const rows = entries.filter(
        (entry) => entry.terms.sellerNodeId === sellerNodeId,
      );
      const row = rows.find((entry) => !entry.legacy) ?? rows[0];
      return (
        row && {
          expiresAt: row.terms.expiresAt,
          requestId: row.requestId,
          uncertain: row.uncertain,
        }
      );
    };
  };
}
