import {
  PaymentSessionError,
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type SessionRequest,
  type SessionSnapshot,
} from '@gyblos/protocol/payment-session';
import type {
  SessionBlockBuyer,
  SessionDeclineProof,
} from '@gyblos/protocol/session-blocks';

import {
  confirmsOtherHolds,
  planReservation,
  sameHold,
} from './batch-session-common';
import { workCheckpoints } from './batch-session-history';
import { releaseRequest } from './batch-session-released-requests';
import type { BatchStore, serial } from './batch-session-store';
import type { BatchBuyerOptions } from './batch-session-types';
import { interruptedHolds, requireIdleWriter } from './batch-session-window';
import {
  BATCH_BUYER_CHECKPOINTS,
  MAX_HOLDS_PER_PUBLICATION,
} from './constants';

type Plan = ReturnType<typeof planReservation>;
type Grant = ReturnType<Plan['grant']>;
interface Entry {
  verify?: () => Promise<void>;
  plan: (admitted: ReadonlySet<string>) => Plan;
  executions?: Set<string>;
}
type Result = { grant: Grant } | { error: PaymentSessionError };

function failure(error: unknown) {
  return error instanceof PaymentSessionError
    ? error
    : new PaymentSessionError(SESSION_CODES.UNAVAILABLE, { cause: error });
}

async function publish(store: BatchStore, entries: Entry[]) {
  const denied = new Map<Entry, PaymentSessionError>();
  await Promise.all(
    entries.map(async (entry) => {
      if (!entry.verify) return;
      try {
        await entry.verify();
      } catch (error) {
        denied.set(entry, failure(error));
      }
    }),
  );
  const admitted = new Set<string>();
  const results: Result[] = [];
  if (denied.size === entries.length)
    return entries.map((entry) => ({ error: denied.get(entry)! }));
  try {
    await store.commitHolds((apply) => {
      for (const entry of entries) {
        const error = denied.get(entry);
        if (error) {
          results.push({ error });
          continue;
        }
        try {
          const plan = entry.plan(admitted);
          apply(plan.change);
          const grant = plan.grant();
          if (grant.fresh) admitted.add(grant.request.requestId);
          results.push({ grant });
        } catch (cause) {
          const rejection = failure(cause);
          denied.set(entry, rejection);
          results.push({ error: rejection });
        }
      }
    });
  } catch (cause) {
    const error = failure(cause);
    return entries.map((entry) => ({ error: denied.get(entry) ?? error }));
  }
  for (const [index, result] of results.entries())
    if ('grant' in result && result.grant.fresh)
      entries[index]!.executions?.add(result.grant.request.requestId);
  return results;
}

export function reservationQueue(
  enqueue: <T>(run: () => Promise<T>, window: boolean) => Promise<T>,
  budget: { queued: number; limit: number },
) {
  let pending: { entries: Entry[]; task: Promise<Result[]> } | undefined;
  function seal() {
    pending = undefined;
  }
  async function reserve(store: BatchStore, entry: Entry) {
    if (budget.queued >= budget.limit)
      throw new PaymentSessionError(SESSION_CODES.BUSY);
    if (!pending || pending.entries.length === MAX_HOLDS_PER_PUBLICATION) {
      const entries: Entry[] = [];
      const task = enqueue(() => {
        if (pending?.entries === entries) seal();
        return publish(store, entries);
      }, true);
      pending = { entries, task };
    } else budget.queued++;
    const index = pending.entries.push(entry) - 1;
    try {
      const result = (await pending.task)[index]!;
      if ('error' in result) throw result.error;
      return result.grant;
    } finally {
      if (index > 0) budget.queued--;
    }
  }
  return { reserve, seal };
}

export function buyerReservations(
  store: BatchStore,
  exclusive: ReturnType<typeof serial>,
  options: BatchBuyerOptions,
): Pick<SessionBlockBuyer, 'beginBlocks' | 'begin'> {
  const check = interruptedHolds(store.read());
  const plan = (request: SessionRequest, blocks: boolean, digest?: string) =>
    planReservation(store, request, options.now(), blocks, digest, check);
  return {
    beginBlocks: (request, questionDigest) => {
      const row = () => plan(request, true, questionDigest);
      if (options.maxInFlight && options.maxInFlight > 1)
        return exclusive.reserve(store, { plan: row });
      return exclusive(async () => {
        const single = row();
        await store.update(single.change);
        return single.grant();
      }, true);
    },
    begin: (request) =>
      exclusive(() => store.update(plan(request, false).change)),
  };
}

export function releaseDeclinedTogether(
  store: BatchStore,
  proofs: readonly SessionDeclineProof[],
) {
  return store.update((state) => {
    requireIdleWriter(state);
    if (
      state.state !== SESSION_STATES.OPEN ||
      !state.maxInFlight ||
      proofs.length < 2 ||
      proofs.length > state.maxInFlight ||
      workCheckpoints(state).length
    )
      return sessionFail(SESSION_CODES.UNVERIFIED);
    const first = proofs[0]!.snapshot;
    const ids = new Set<string>();
    let total = 0n;
    for (const {
      request,
      snapshot,
      absentRequestId,
      releasedDigest,
    } of proofs) {
      const id = request.requestId;
      if (
        ids.has(id) ||
        absentRequestId !== id ||
        releasedDigest !== request.requestDigest ||
        !sameHold(state, request, state.blocks?.[id]?.questionDigest) ||
        snapshot.channelId !== state.channelId ||
        snapshot.state !== SESSION_STATES.OPEN ||
        snapshot.expiresAt !== state.terms.expiresAt ||
        snapshot.cumulativeAtomic !== state.cumulativeAtomic ||
        snapshot.reservedAtomic !== first.reservedAtomic
      )
        return sessionFail(SESSION_CODES.UNVERIFIED);
      ids.add(id);
      total += BigInt(request.maxAtomic);
    }
    if (!confirmsOtherHolds(state, String(total), true, first))
      return sessionFail(SESSION_CODES.UNVERIFIED);
    for (const id of ids) releaseRequest(state, state.requests[id]!);
  });
}

export function releaseDeclined(
  store: BatchStore,
  channelId: string,
  request: SessionRequest,
  counted: boolean,
  proof?: { snapshot: SessionSnapshot; exact: boolean },
) {
  return store.update((state) => {
    requireIdleWriter(state);
    const entry = state.requests[request.requestId];
    const block = state.blocks?.[request.requestId];
    if (
      state.channelId !== channelId ||
      state.state !== SESSION_STATES.OPEN ||
      !entry ||
      entry.requestDigest !== request.requestDigest ||
      entry.maxAtomic !== request.maxAtomic ||
      entry.accepted ||
      entry.bill ||
      block?.pending ||
      block?.accepted ||
      (proof &&
        !confirmsOtherHolds(
          state,
          request.maxAtomic,
          proof.exact,
          proof.snapshot,
        )) ||
      (!state.maxInFlight &&
        block &&
        block.baseAtomic !== state.cumulativeAtomic) ||
      workCheckpoints(state).length
    )
      return sessionFail(SESSION_CODES.UNVERIFIED);
    if (!state.maxInFlight)
      state.pending[BATCH_BUYER_CHECKPOINTS.DECLINED_REQUEST] =
        request.requestId;
    if (counted) return releaseRequest(state, entry);
    delete state.requests[request.requestId];
    if (state.blocks) delete state.blocks[request.requestId];
  });
}
