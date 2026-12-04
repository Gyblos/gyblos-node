import { HTTP_STATUS } from '@gyblos/config';

import {
  GATEWAY_CODES,
  GATEWAY_DIAGNOSTICS,
  GATEWAY_LIMITS,
  type GatewayCode,
} from './gateway/constants';

export interface GatewayKeyEvidence {
  accepted: number;
  buyerRefusals: number;
  gatewayRefusals: number;
  rateRefusals: number;
  concurrencyRefusals: number;
  peakInFlight: number;
  firstSeen: number;
  lastSeen: number;
}

export type GatewayKeyEvidenceSnapshot = Record<string, GatewayKeyEvidence>;

export function gatewayKeyEvidence(now = () => Date.now()) {
  const rows = new Map<string, GatewayKeyEvidence>();
  const inFlight = new Map<string, number>();
  function prefixOf(digest: string) {
    return digest.slice(0, GATEWAY_DIAGNOSTICS.prefixChars);
  }
  function row(digest: string) {
    const prefix = prefixOf(digest);
    let current = rows.get(prefix);
    if (!current) {
      if (rows.size >= GATEWAY_LIMITS.keyEntries) {
        const oldest = rows.keys().next();
        if (!oldest.done) rows.delete(oldest.value);
      }
      const at = now();
      current = {
        accepted: 0,
        buyerRefusals: 0,
        gatewayRefusals: 0,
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
    refused(digest: string, code: GatewayCode) {
      const current = rows.get(prefixOf(digest));
      if (!current) return;
      current.lastSeen = now();
      current.gatewayRefusals += 1;
      if (code === GATEWAY_CODES.RATE_LIMITED) current.rateRefusals += 1;
      if (code === GATEWAY_CODES.CONCURRENCY_LIMITED)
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
    snapshot(): GatewayKeyEvidenceSnapshot {
      return Object.fromEntries(
        [...rows].map(([prefix, current]) => [prefix, { ...current }]),
      );
    },
  };
}
export type GatewayKeyEvidenceTracker = ReturnType<typeof gatewayKeyEvidence>;
