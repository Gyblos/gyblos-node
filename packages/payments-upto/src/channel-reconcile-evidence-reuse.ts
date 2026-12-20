import { createHash } from 'node:crypto';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { canonicalJson } from '@gyblos/protocol';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
} from '@gyblos/protocol/payment-session';

import { readBatchRecord } from './batch-session-state';
import type { BatchRecord } from './batch-session-types';
import type {
  BatchObserverOptions,
  ObserverState,
} from './channel-reconcile-evidence-observer';
import { verifyPaymentNetwork, type PaymentGenesisRpc } from './seller-network';

export function openingProofKey(record: BatchRecord) {
  return record.channelId + '\0' + canonicalJson(record.opening);
}

export async function verifiedOpeningRecord(
  state: ObserverState,
  signal?: AbortSignal,
  rpc: PaymentGenesisRpc = state.rpc,
) {
  await verifyPaymentNetwork(rpc, state.terms.network, signal);
  const record = await readBatchRecord(
    state.options.paths,
    state.options.generationChannelId,
  );
  if (
    !record?.opening ||
    canonicalJson(record.terms) !== canonicalJson(state.terms)
  )
    return sessionFail(SESSION_CODES.UNVERIFIED);
  return record;
}

export async function reusedStatus(state: ObserverState, channelId: string) {
  const record = await verifiedOpeningRecord(state);
  if (record.state !== SESSION_STATES.OPEN || channelId !== record.channelId)
    return sessionFail(SESSION_CODES.UNVERIFIED);
  if (state.provenSettlement === openingProofKey(record))
    return SESSION_STATES.CLOSED;
  return SESSION_STATES.OPEN;
}

export function openingCache() {
  const proofs = new Map<string, { readonly signature: string }>();
  return (options: BatchObserverOptions, record: BatchRecord) => {
    const scope = createHash('sha256')
      .update(
        canonicalJson([
          options.rpcUrl,
          options.paths.state,
          options.generationChannelId ?? null,
          record.terms,
          record.channelId,
          record.opening,
        ]),
      )
      .digest('hex');
    const prior = proofs.get(scope);
    let fresh: string | undefined;
    const invalidate = () => {
      if (prior && proofs.get(scope) === prior) proofs.delete(scope);
    };
    return {
      fresh: () => fresh,
      invalidate,
      listed(transactions: readonly string[]) {
        if (
          prior &&
          proofs.get(scope) === prior &&
          transactions.includes(prior.signature)
        )
          return prior.signature;
        invalidate();
        return undefined;
      },
      verified(transaction: string) {
        fresh = transaction;
        proofs.delete(scope);
        if (proofs.size >= BATCH_SESSION_DEFAULTS.maxSessions) {
          const oldest = proofs.keys().next();
          if (!oldest.done) proofs.delete(oldest.value);
        }
        proofs.set(scope, { signature: transaction });
      },
    };
  };
}
