import type { CachedInputTotals } from '@gyblos/node/cached-input';
import {
  CACHED_INPUT,
  EARNINGS,
  RECEIPT_STORAGE,
  SELLER_TRANSPORT_MODES,
} from '@gyblos/node/constants';
import type { EarningsMetrics } from '@gyblos/node/offer-earnings';
import { listReceipts, receiptUploadHealth } from '@gyblos/node/receipts';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import type { Listing } from './cli-next';
import { STATUS, type StatusResult } from './constants';
import type { SellerOutput } from './seller-home';
import {
  outputRate,
  receiptActivity,
  type ActivityWindow,
  type DaemonStatus,
} from './status';
import {
  readCachedInput,
  readSellerEarnings,
  type DaemonFile,
} from './status-system';

const COLUMN = 13;
const PERCENT = 100;

export const line = (label: string, value: string) =>
  `  ${label.padEnd(COLUMN)} ${value}\n`;

export const iso = (time: number) =>
  new Date(time).toISOString().replace(/\.\d+Z$/, 'Z');

function windowLine(window: ActivityWindow) {
  const { completed, failed, cancelled, outputTokens } = window;
  const rate = outputRate(window);
  const speed =
    rate === undefined ? '' : `; ~${rate.toFixed(1)} output tokens/s`;
  return `${completed} completed, ${failed} failed, ${cancelled} cancelled; ${outputTokens} output tokens${speed}`;
}

export async function activityReport(
  homeEnvironment: SellerOutput['env'],
  nodeId: string,
  now: number,
) {
  let entries;
  try {
    entries = await listReceipts({
      environment: homeEnvironment,
      role: P2P_ROLES.SELLER,
      nodeId,
      now: () => now,
    });
  } catch {
    return {
      text: line(
        'receipts',
        'unavailable (corrupt, locked or unsafe receipt file)',
      ),
      data: { unavailable: true },
    };
  }
  const activity = receiptActivity(entries, now);
  return {
    text: [
      line('last 24h', windowLine(activity.day)),
      line(
        `last ${RECEIPT_STORAGE.retentionMs / STATUS.dayMs} days`,
        windowLine(activity.week),
      ),
      line(
        'last request',
        activity.lastAt === undefined ? 'none' : iso(activity.lastAt),
      ),
      ...activity.codes.map(([code, count]) =>
        line('code', `${code} x${count}`),
      ),
    ].join(''),
    data: {
      day: activity.day,
      week: activity.week,
      lastAt: activity.lastAt === undefined ? null : iso(activity.lastAt),
      codes: activity.codes.map(([code, count]) => ({ code, count })),
    },
  };
}

function cachedInputValue(total: CachedInputTotals) {
  const { modelId, answers, reported, inputTokens, cachedTokens } = total;
  const count = `${answers} answer${answers === 1 ? '' : 's'}`;
  if (reported === 0)
    return `${modelId}: not reported by the engine (${count}, last ${CACHED_INPUT.days} days)`;
  const share = ((cachedTokens / inputTokens) * PERCENT).toFixed(1);
  return `${modelId}: ${share}% of ${inputTokens} input tokens, last ${CACHED_INPUT.days} days (${reported} of ${count} reported it)`;
}

function decimal(value: string, precision: number) {
  const negative = value.startsWith('-');
  const digits = (negative ? value.slice(1) : value).padStart(
    precision + 1,
    '0',
  );
  const fraction = digits.slice(-precision).replace(/0+$/, '');
  return (
    (negative ? '-' : '') +
    digits.slice(0, -precision) +
    (fraction ? '.' + fraction : '')
  );
}

function estimate(value: EarningsMetrics | null) {
  if (!value) return 'unavailable';
  const margin =
    value.marginBps === null
      ? 'unavailable'
      : decimal(value.marginBps, EARNINGS.marginPrecision) + '%';
  return (
    [
      'cost ' + decimal(value.costPicoUsd, EARNINGS.precision),
      'revenue ' + decimal(value.revenuePicoUsd, EARNINGS.precision),
      'profit ' + decimal(value.profitPicoUsd, EARNINGS.precision),
      'margin ' + margin,
      'cache savings ' + decimal(value.savingsPicoUsd, EARNINGS.precision),
    ].join(', ') + (value.loss ? ' (loss)' : '')
  );
}

export async function usageReport(
  environment: SellerOutput['env'],
  now: number,
) {
  const cachedInput = await readCachedInput(environment, now);
  const estimatedEarnings = await readSellerEarnings(environment, now);
  const cacheText = cachedInput
    ? cachedInput
        .map((total) => line('cached input', cachedInputValue(total)))
        .join('')
    : line('cached input', 'file unreadable');
  const estimatesText = estimatedEarnings
    ? estimatedEarnings
        .map((row) =>
          [
            line(
              'estimated earnings',
              row.modelId +
                ' in USD before approval and settlement, last ' +
                row.days +
                ' UTC days, ' +
                row.reported +
                ' reported, ' +
                row.missing +
                ' missing',
            ),
            line('total', estimate(row.totals)),
            line('latest', estimate(row.latest)),
          ].join(''),
        )
        .join('')
    : line('estimated earnings', 'file unreadable');
  return {
    text: cacheText + estimatesText,
    data: {
      cachedInput: cachedInput ?? null,
      ...(estimatedEarnings?.length !== 0 && {
        estimatedEarnings: estimatedEarnings ?? null,
      }),
    },
  };
}

export async function receiptQueueReport(
  environment: SellerOutput['env'],
  nodeId: string,
) {
  try {
    const health = await receiptUploadHealth({
      environment,
      nodeId,
      role: P2P_ROLES.SELLER,
    });
    return {
      text: line(
        'receipt queue',
        `${health.pendingEntries} pending; ${health.pendingBytes} reserved bytes; ${health.rejectedWrites} rejected writes${health.full ? '; FULL: new receipts cannot be saved' : ''}`,
      ),
      data: {
        pendingEntries: health.pendingEntries,
        pendingBytes: health.pendingBytes,
        rejectedWrites: health.rejectedWrites,
        full: health.full,
      },
    };
  } catch {
    return {
      text: line(
        'receipt queue',
        'unavailable; receipt storage needs attention',
      ),
      data: { unavailable: true },
    };
  }
}

export function transportLines(daemon: DaemonFile) {
  if (daemon.kind !== 'read' || !daemon.status.transportMode) return '';
  const mode = daemon.status.transportMode;
  const active = line('transport', mode);
  if (!daemon.status.configuredTransportMode) return active;
  const unavailable = mode === SELLER_TRANSPORT_MODES.HTTPS ? 'Iroh' : 'HTTPS';
  return (
    active +
    line('degraded', `Configured for both. ${unavailable} did not start.`)
  );
}

export function daemonDocument(daemon: DaemonFile) {
  if (daemon.kind === 'missing') return { kind: 'missing' };
  if (daemon.kind === 'unreadable') return { kind: 'unreadable' };
  return {
    kind: 'read',
    state: daemon.status.state,
    transportMode: daemon.status.transportMode,
    ...(daemon.status.configuredTransportMode && {
      configuredTransportMode: daemon.status.configuredTransportMode,
      degraded: true,
    }),
    phase: daemon.status.phase ?? null,
    code: daemon.status.code ?? null,
    updatedAt: iso(daemon.updatedAt),
    offers: daemon.status.offers ?? [],
  };
}

export interface DiscoveryDocument {
  text: string;
  listing: Listing;
  publish?: boolean;
  url?: string;
  refused?: string | null;
  uptime?: string | null;
  github?: string | null;
  configInvalid?: true;
  online?: boolean;
}

export interface StatusDocumentInput {
  nodeId: string;
  owner: string;
  service: string;
  container: boolean;
  legacyService: boolean;
  daemon: DaemonFile;
  daemonStatus: DaemonStatus | undefined;
  listing: DiscoveryDocument;
  online: boolean;
  receipts: { data: Record<string, unknown> };
  activity: { data: Record<string, unknown> };
  usage: Awaited<ReturnType<typeof usageReport>>;
  result: StatusResult;
  failure: { code?: string; phase?: string } | undefined;
  failureLine: string | undefined;
  next: string | undefined;
  update: string | undefined;
}

export function statusDocument(input: StatusDocumentInput) {
  return {
    nodeId: input.nodeId,
    owner: input.owner,
    service: { state: input.service, container: input.container },
    legacyService: input.legacyService,
    daemon: daemonDocument(input.daemon),
    offers: (input.daemonStatus?.offers ?? []).map((offer) => ({
      modelId: offer.modelId,
      engine: offer.engine,
      listed: offer.listed,
      maxConcurrentRequests: offer.maxConcurrentRequests,
    })),
    maxConcurrentRequests: input.daemonStatus?.maxConcurrentRequests ?? null,
    discovery: {
      listing: input.listing.listing,
      text: input.listing.text,
      publish: input.listing.publish ?? null,
      url: input.listing.url ?? null,
      refused: input.listing.refused ?? null,
      online: input.online,
      uptime: input.listing.uptime ?? null,
      github: input.listing.github ?? null,
      configInvalid: input.listing.configInvalid === true,
    },
    activity: { receipts: input.receipts.data, ...input.activity.data },
    ...input.usage.data,
    result: input.result,
    failure: input.failure
      ? {
          code: input.failure.code ?? null,
          phase: input.failure.phase ?? null,
          hint: input.failureLine ?? null,
        }
      : null,
    next: input.next ?? null,
    update: input.update ?? null,
  };
}
