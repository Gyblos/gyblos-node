import {
  BATCH_SESSION_DEFAULTS,
  BUYER_IDLE_CLOSES,
} from '@gyblos/config/batch-session';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import type { StartChannelWork } from './buyer-channel-prepare';
import { InsufficientWalletBalanceError } from './buyer-paid-error';
import { growingPause } from './operation';
import type { DepositShortfall } from './session-policy';
import type { PoolState } from './session-pool-state';

export interface PoolQuestion {
  ended: AbortSignal;
  fixed: boolean;
}
export interface ReleaseTurn {
  authorize: StartChannelWork;
  released: boolean;
}
interface FreedDeposit {
  sellerNodeId: string;
  atomic: bigint;
  dropped: Promise<void>;
  drop(): void;
}

export function createFreedDeposits(reserved: ReadonlyMap<string, bigint>) {
  const kept = new Map<AbortSignal, FreedDeposit>();
  const freed = new WeakMap<AbortSignal, bigint>();
  const elsewhere = (sellerNodeId: string) =>
    [...kept.values()].filter((held) => held.sellerNodeId !== sellerNodeId);
  return {
    elsewhere,
    keep(
      { ended }: PoolQuestion,
      sellerNodeId: string,
      available: bigint,
      deposit: bigint,
    ) {
      freed.set(ended, available);
      kept.get(ended)?.drop();
      if (ended.aborted) return;
      let resolve = () => {};
      const dropped = new Promise<void>((done) => {
        resolve = done;
      });
      const drop = () => {
        clearTimeout(limit);
        ended.removeEventListener('abort', drop);
        kept.delete(ended);
        resolve();
      };
      const limit = setTimeout(
        drop,
        BATCH_SESSION_DEFAULTS.freedDepositMs,
      ).unref();
      ended.addEventListener('abort', drop, { once: true });
      const atomic = available < deposit ? available : deposit;
      kept.set(ended, { sellerNodeId, atomic, dropped, drop });
    },
    keeps: ({ ended }: PoolQuestion) => kept.has(ended),
    freedEnough: ({ ended }: PoolQuestion, target: bigint) =>
      (freed.get(ended) ?? 0n) >= target,
    follow(question: PoolQuestion | undefined, sellerNodeId: string) {
      const held = question && kept.get(question.ended);
      if (held) held.sellerNodeId = sellerNodeId;
    },
    spent(sellerNodeId: string) {
      for (const held of kept.values())
        if (held.sellerNodeId === sellerNodeId) held.drop();
    },
    heldFrom(sellerNodeId: string) {
      const held = new Map<string, bigint>();
      for (const { sellerNodeId: id, atomic } of elsewhere(sellerNodeId))
        held.set(id, (held.get(id) ?? 0n) + atomic);
      for (const [id, atomic] of reserved)
        if (id !== sellerNodeId && atomic > (held.get(id) ?? 0n))
          held.set(id, atomic);
      return [...held.values()].reduce((total, atomic) => total + atomic, 0n);
    },
  };
}

type IdleClose = { at: number };
export function createIdleCloses() {
  const { maxCloses, windowMs } = BUYER_IDLE_CLOSES;
  const recent = new Set<IdleClose>();
  return {
    take(count: number, now: number): IdleClose[] {
      for (const close of recent)
        if (Math.abs(now - close.at) >= windowMs) recent.delete(close);
      if (recent.size + count > maxCloses) return [];
      const taken = Array.from({ length: count }, () => ({ at: now }));
      for (const close of taken) recent.add(close);
      return taken;
    },
    giveBack(taken: readonly IdleClose[]) {
      for (const close of taken) recent.delete(close);
    },
  };
}

export function checkFreedByOther<Remote extends BatchDestination>(
  { admission, options }: PoolState<Remote>,
  { offer }: SignedOfferV2,
  { balance }: DepositShortfall,
) {
  if (admission.releases.freed.elsewhere(offer.nodeId).length > 0)
    throw new InsufficientWalletBalanceError({
      required_atomic: options.policy.depositAtomic,
      balance_atomic: String(balance),
      network: offer.network,
      mint: offer.mint,
      deposit_address: offer.buyer,
    });
}

export function refundShown<Remote extends BatchDestination>(
  { admission: { releases } }: PoolState<Remote>,
  question: PoolQuestion,
  { target, refresh }: DepositShortfall,
  signal: AbortSignal,
) {
  return async () => {
    const pause = growingPause(
      BATCH_SESSION_DEFAULTS.busyResendMs,
      BATCH_SESSION_DEFAULTS.busyResendMaxMs,
      signal,
    );
    while (releases.freed.keeps(question)) {
      const available = await refresh();
      if (available === null || available >= target) return;
      await pause();
    }
  };
}
