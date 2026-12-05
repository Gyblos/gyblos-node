import { ROLE_FILES, rolePathIn, type HomeEnvironment } from '@gyblos/config';
import { PromoRedemptionLedger } from '@gyblos/core/promo-codes';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  createDiagnostics,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';
import {
  acquireProcessLock,
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { PROMO_REDEMPTIONS as STORE } from './constants';

interface PromoClaim {
  nonce: string;
  buyerNodeId: string;
  expiresAt: number;
  allowed?: () => boolean;
}

function liveClaim(claim: PromoClaim, now: () => number) {
  return claim.expiresAt > now() && claim.allowed?.() !== false;
}

async function activeLedger(path: string, now: () => number) {
  const previous = await readPrivateFile(path, STORE.maxBytes);
  const rows: unknown =
    previous === undefined ? undefined : JSON.parse(previous);
  const at = now();
  const ledger = PromoRedemptionLedger.restore(rows, at);
  const before = ledger.snapshot();
  const pruned =
    rows !== undefined &&
    rows !== null &&
    typeof rows === 'object' &&
    Object.keys(rows).length !== Object.keys(before).length;
  return { ledger, before, pruned };
}

export async function loadPromoRedemptions(
  environment: HomeEnvironment,
  sink?: DiagnosticSink,
  now = Date.now,
) {
  const path = rolePathIn(
    environment,
    P2P_ROLES.SELLER,
    ROLE_FILES.sellerPromoRedemptions,
  );
  const lockPath = rolePathIn(
    environment,
    P2P_ROLES.SELLER,
    ROLE_FILES.sellerPromoRedemptionsLock,
  );
  const diagnostics = createDiagnostics({
    component: STORE.component,
    operation: STORE.operation,
    phases: [STORE.phase],
    codes: [STORE.capacity, STORE.unavailable, STORE.release],
    sink,
  });
  async function update(claim?: PromoClaim) {
    const report = diagnostics.start();
    try {
      const lock = await acquireProcessLock(lockPath);
      try {
        const { ledger, before, pruned } = await activeLedger(path, now);
        if (claim) {
          if (
            !liveClaim(claim, now) ||
            !ledger.redeem(claim.nonce, claim.buyerNodeId, claim.expiresAt)
          )
            return false;
          const existing = before[claim.nonce];
          if (
            !pruned &&
            typeof existing === 'object' &&
            existing.expiresAt === claim.expiresAt
          )
            return true;
        } else if (!pruned) return true;
        const next = JSON.stringify(ledger.snapshot()) + '\n';
        if (Buffer.byteLength(next) > STORE.maxBytes) {
          report.report({ phase: STORE.phase, code: STORE.capacity });
          return !!claim && before[claim.nonce] === claim.buyerNodeId;
        }
        await lock.verify();
        if (claim && !liveClaim(claim, now)) return false;
        await writePrivateFile(path, next, STORE.maxBytes);
        return true;
      } finally {
        try {
          await lock.release();
        } catch {
          report.report({ phase: STORE.phase, code: STORE.release });
        }
      }
    } catch {
      report.report({ phase: STORE.phase, code: STORE.unavailable });
      return false;
    }
  }
  await update();
  let pending = Promise.resolve(true);
  return {
    redeem(
      nonce: string,
      buyerNodeId: string,
      expiresAt: number,
      allowed?: () => boolean,
    ) {
      pending = pending.then(() =>
        update({ nonce, buyerNodeId, expiresAt, allowed }),
      );
      return pending;
    },
  };
}
