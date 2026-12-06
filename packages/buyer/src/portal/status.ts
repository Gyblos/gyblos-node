import { setTimeout as delay } from 'node:timers/promises';

import type { HomeEnvironment } from '@gyblos/config/home';
import { buyerPortalLayout } from '@gyblos/config/home-portal';
import { readPrivateFile } from '@gyblos/runtime/private-file';

import type { PortalKeyEvidenceSnapshot } from '../portal-evidence';
import {
  PORTAL_DIAGNOSTICS,
  PORTAL_LIMITS,
  PORTAL_STARTUP_CODES,
  PORTAL_STATE,
} from './constants';
import { BuyerPortalStartupError } from './startup-error';

export type BuyerPortalStatus =
  | { running: null }
  | { running: false }
  | {
      running: true;
      ready: boolean;
      unidentified?: true;
      inFlight?: number;
      draining?: boolean;
      port: number;
      upstreamPort: number;
      keys?: PortalKeyEvidenceSnapshot;
    };

const isPort = (value: unknown): value is number =>
  Number.isSafeInteger(value) && typeof value === 'number' && value > 0;

function parseState(text: string) {
  try {
    const value: unknown = JSON.parse(text);
    if (
      value &&
      typeof value === 'object' &&
      'version' in value &&
      value.version === PORTAL_STATE.version &&
      'port' in value &&
      isPort(value.port) &&
      'upstreamPort' in value &&
      isPort(value.upstreamPort)
    ) {
      const evidence = parseKeyEvidence(
        'keys' in value ? value.keys : undefined,
      );
      if (evidence === null) return undefined;
      return {
        ...(evidence ? { keys: evidence } : {}),
        snapshot:
          'instance' in value &&
          typeof value.instance === 'string' &&
          'sequence' in value &&
          typeof value.sequence === 'number' &&
          Number.isSafeInteger(value.sequence) &&
          'writtenAt' in value &&
          typeof value.writtenAt === 'number' &&
          'pid' in value &&
          isPort(value.pid) &&
          'draining' in value &&
          typeof value.draining === 'boolean' &&
          'inFlight' in value &&
          typeof value.inFlight === 'number' &&
          Number.isSafeInteger(value.inFlight) &&
          value.inFlight >= 0 &&
          'ready' in value &&
          typeof value.ready === 'boolean'
            ? {
                instance: value.instance,
                sequence: value.sequence,
                writtenAt: value.writtenAt,
                draining: value.draining,
                inFlight: value.inFlight,
                ready: value.ready,
              }
            : undefined,
        port: value.port,
        upstreamPort: value.upstreamPort,
        ...('unidentified' in value && value.unidentified === true
          ? { unidentified: true as const }
          : {}),
      };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

const validDateTime = (value: number) =>
  !Number.isNaN(new Date(value).getTime());

function evidenceNumber(row: object, name: string) {
  const value = Object.getOwnPropertyDescriptor(row, name)?.value;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function parseKeyEvidence(value: unknown) {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  if (entries.length === 0) return undefined;
  if (entries.length > PORTAL_LIMITS.keyEntries) return null;
  const keys: PortalKeyEvidenceSnapshot = {};
  for (const [prefix, row] of entries) {
    if (
      prefix.length !== PORTAL_DIAGNOSTICS.prefixChars ||
      !/^[0-9a-f]+$/.test(prefix) ||
      !row ||
      typeof row !== 'object' ||
      Array.isArray(row)
    )
      return null;
    const accepted = evidenceNumber(row, 'accepted');
    const buyerRefusals = evidenceNumber(row, 'buyerRefusals');
    const portalRefusals = evidenceNumber(row, 'portalRefusals');
    const rateRefusals = evidenceNumber(row, 'rateRefusals');
    const concurrencyRefusals = evidenceNumber(row, 'concurrencyRefusals');
    const peakInFlight = evidenceNumber(row, 'peakInFlight');
    const firstSeen = evidenceNumber(row, 'firstSeen');
    const lastSeen = evidenceNumber(row, 'lastSeen');
    if (
      accepted === undefined ||
      buyerRefusals === undefined ||
      portalRefusals === undefined ||
      rateRefusals === undefined ||
      concurrencyRefusals === undefined ||
      peakInFlight === undefined ||
      firstSeen === undefined ||
      lastSeen === undefined ||
      firstSeen > lastSeen ||
      !validDateTime(firstSeen) ||
      !validDateTime(lastSeen)
    )
      return null;
    keys[prefix] = {
      accepted,
      buyerRefusals,
      portalRefusals,
      rateRefusals,
      concurrencyRefusals,
      peakInFlight,
      firstSeen,
      lastSeen,
    };
  }
  return keys;
}

async function missingSnapshot(lock: string): Promise<BuyerPortalStatus> {
  const owner = await readPrivateFile(lock, PORTAL_STATE.maxBytes).catch(
    () => null,
  );
  return owner === undefined ? { running: false } : { running: null };
}

export async function buyerPortalStatus(
  environment: HomeEnvironment,
): Promise<BuyerPortalStatus> {
  const layout = buyerPortalLayout(environment);
  const deadline = performance.now() + PORTAL_STATE.statusMs;
  let initial: { instance: string; sequence: number } | undefined;
  for (;;) {
    const text = await readPrivateFile(
      layout.state,
      PORTAL_STATE.maxBytes,
    ).catch(() => null);
    if (text === undefined) return missingSnapshot(layout.lock);
    if (text !== null) {
      const state = parseState(text);
      if (!state) throw new BuyerPortalStartupError(PORTAL_STARTUP_CODES.STATE);
      const { snapshot, ...endpoint } = state;
      if (
        !snapshot ||
        Math.abs(Date.now() - snapshot.writtenAt) > PORTAL_STATE.statusMs
      )
        return { running: null };
      if (
        initial?.instance === snapshot.instance &&
        snapshot.sequence > initial.sequence
      ) {
        return {
          running: true,
          ...endpoint,
          ready: snapshot.ready,
          draining: snapshot.draining,
          inFlight: snapshot.inFlight,
        };
      }
      initial = snapshot;
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      if (text === null)
        throw new BuyerPortalStartupError(PORTAL_STARTUP_CODES.STATE);
      return { running: null };
    }
    await delay(Math.min(PORTAL_STATE.pollMs, remaining));
  }
}
