import { HTTP_STATUS } from '@gyblos/config';

import {
  PORTAL_CODES,
  PORTAL_DIAGNOSTICS,
  PORTAL_LIMITS,
  type PortalCode,
} from './portal/constants';

export interface PortalKeyEvidence {
  accepted: number;
  buyerRefusals: number;
  portalRefusals: number;
  rateRefusals: number;
  concurrencyRefusals: number;
  peakInFlight: number;
  firstSeen: number;
  lastSeen: number;
}

export type PortalKeyEvidenceSnapshot = Record<string, PortalKeyEvidence>;

export function portalKeyEvidence(now = () => Date.now()) {
  const rows = new Map<string, PortalKeyEvidence>();
  const inFlight = new Map<string, number>();
  function prefixOf(digest: string) {
    return digest.slice(0, PORTAL_DIAGNOSTICS.prefixChars);
  }
  function row(digest: string) {
    const prefix = prefixOf(digest);
    let current = rows.get(prefix);
    if (!current) {
      if (rows.size >= PORTAL_LIMITS.keyEntries) {
        const oldest = rows.keys().next();
        if (!oldest.done) rows.delete(oldest.value);
      }
      const at = now();
      current = {
        accepted: 0,
        buyerRefusals: 0,
        portalRefusals: 0,
        rateRefusals: 0,
        concurrencyRefusals: 0,
        peakInFlight: inFlight.get(prefix) ?? 0,
        firstSeen: at,
        lastSeen: at,
      };
      rows.set(prefix, current);
    }
    current.lastSeen = now();
    return current;
  }
  return {
    refused(digest: string, code: PortalCode) {
      const current = rows.get(prefixOf(digest));
      if (!current) return;
      current.lastSeen = now();
      current.portalRefusals += 1;
      if (code === PORTAL_CODES.RATE_LIMITED) current.rateRefusals += 1;
      if (code === PORTAL_CODES.CONCURRENCY_LIMITED)
        current.concurrencyRefusals += 1;
    },
    forwarded(digest: string) {
      const prefix = prefixOf(digest);
      const active = (inFlight.get(prefix) ?? 0) + 1;
      inFlight.set(prefix, active);
      const current = rows.get(prefix);
      if (!current) return;
      current.lastSeen = now();
      current.peakInFlight = Math.max(current.peakInFlight, active);
    },
    upstream(digest: string, status: number) {
      const prefix = prefixOf(digest);
      if (status === HTTP_STATUS.unauthorized) {
        const current = rows.get(prefix);
        if (!current) return;
        current.lastSeen = now();
        current.buyerRefusals += 1;
        return;
      }
      const current = row(digest);
      if (status < HTTP_STATUS.badRequest) current.accepted += 1;
      else if (status < HTTP_STATUS.internalServerError)
        current.buyerRefusals += 1;
    },
    finished(digest: string) {
      const prefix = prefixOf(digest);
      const active = Math.max(0, (inFlight.get(prefix) ?? 0) - 1);
      if (active) inFlight.set(prefix, active);
      else inFlight.delete(prefix);
    },
    snapshot(): PortalKeyEvidenceSnapshot {
      return Object.fromEntries(
        [...rows].map(([prefix, current]) => [prefix, { ...current }]),
      );
    },
  };
}
export type PortalKeyEvidenceTracker = ReturnType<typeof portalKeyEvidence>;
