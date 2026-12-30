import {
  ATTEMPTS_PER_REQUEST,
  connectionsPerWindow,
  TRANSPORT_LIMITS,
  type TransportLimits,
} from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  CONTROL_CAPACITY,
  FREE_EXECUTION_ADMISSION,
} from '@gyblos/core/constants';
import { GenerationSlots } from '@gyblos/core/generation-slots';

import {
  MIN_CONNECTIONS_PER_SLOT,
  NODE_CONFIG_ISSUE_CODES,
  OPERATIONS_PER_SLOT,
  POOL_CONNECTIONS_PER_SLOT,
  SELLER_LIMIT_CEILINGS,
} from './constants';
import {
  flag,
  integer,
  optional,
  table,
  unknownKeys,
  withoutUndefined,
  type ConfigPath,
  type IssueList,
} from './node-config-fields';

export interface NodeLimits {
  maxConcurrentRequests?: number;
  maxConnections?: number;
  requestsPerMinute?: number;
  globalRequestsPerMinute?: number;
  maxFreeBuyersPerDay?: number;
  maxSessions?: number;
  sessionWindow?: number;
  longRequests?: boolean;
}

export interface SellerLimits {
  maxConcurrentRequests?: number;
  transport: TransportLimits;
  maxFreeBuyers: number;
  maxSessions: number;
  sessionWindow?: number;
  longRequests: boolean;
}
const LONG_REQUESTS_KEY = 'long_requests';
export const CONCURRENT_REQUESTS_KEY = 'max_concurrent_requests';

const LIMIT_KEYS = {
  [CONCURRENT_REQUESTS_KEY]: 'maxConcurrentRequests',
  max_connections: 'maxConnections',
  requests_per_minute: 'requestsPerMinute',
  global_requests_per_minute: 'globalRequestsPerMinute',
  max_free_buyers_per_day: 'maxFreeBuyersPerDay',
  max_sessions: 'maxSessions',
  session_window: 'sessionWindow',
} as const satisfies Record<string, keyof NodeLimits>;
// The key blamed when the budget does not fit: the first one the file sets, totals first.
const BUDGET_KEYS = [
  'global_requests_per_minute',
  'requests_per_minute',
  'max_connections',
] as const;

export function readLimit(
  value: unknown,
  path: ConfigPath,
  issues: IssueList,
  ceiling: number,
  minimum = 1,
) {
  const parsed = integer(value, path, issues);
  if (parsed === undefined) return undefined;
  if (parsed < BigInt(minimum) || parsed > BigInt(ceiling))
    return issues.add(NODE_CONFIG_ISSUE_CODES.INVALID_LIMIT, path);
  return Number(parsed);
}

// The values the seller serves with: the file's [limits] over the built-in defaults. "Per minute" holds
// because the rate window (TRANSPORT_LIMITS.rateWindowMs) is fixed at one minute.
export function sellerLimits(
  limits: NodeLimits = {},
  offers: Offers = 1,
): SellerLimits {
  const { maxConcurrentRequests } = limits;
  const requests = requestsAtOnce(maxConcurrentRequests, offers);
  const requestsPerWindow =
    limits.requestsPerMinute ?? TRANSPORT_LIMITS.requestsPerWindow;
  const paidRequestsPerWindow =
    limits.requestsPerMinute ?? TRANSPORT_LIMITS.paidRequestsPerWindow;
  const maxConnections =
    limits.maxConnections ??
    Math.max(
      TRANSPORT_LIMITS.maxConnections,
      Math.min(
        requests * POOL_CONNECTIONS_PER_SLOT,
        SELLER_LIMIT_CEILINGS.maxConnections,
        maxConcurrentRequests === undefined && limits.globalRequestsPerMinute
          ? Math.floor(limits.globalRequestsPerMinute / requestsPerWindow)
          : Number.POSITIVE_INFINITY,
      ),
    );
  const globalRequestsPerWindow =
    limits.globalRequestsPerMinute ??
    Math.max(
      TRANSPORT_LIMITS.globalRequestsPerWindow,
      requests > 1
        ? maxConnections * requestsPerWindow +
            requests * (paidRequestsPerWindow - requestsPerWindow)
        : 0,
    );
  const connections = connectionsPerWindow(
    requestsPerWindow,
    paidRequestsPerWindow,
  );
  return {
    ...(maxConcurrentRequests === undefined ? {} : { maxConcurrentRequests }),
    transport: {
      ...TRANSPORT_LIMITS,
      maxConcurrent: Math.max(
        TRANSPORT_LIMITS.maxConcurrent,
        requests * OPERATIONS_PER_SLOT,
      ),
      maxConnections,
      requestsPerWindow,
      paidRequestsPerWindow,
      globalRequestsPerWindow,
      // Connection attempts scale with what one request costs (see CONNECTIONS_PER_REQUEST), so they
      // never cap a raised request rate below what was configured, nor drop below the built-in values.
      connectionAttemptsPerPeer: Math.max(
        TRANSPORT_LIMITS.connectionAttemptsPerPeer,
        connections,
      ),
      connectionAttemptsPerSource: Math.max(
        TRANSPORT_LIMITS.connectionAttemptsPerSource,
        connections * 2,
      ),
      connectionAttemptsPerWindow: Math.max(
        TRANSPORT_LIMITS.connectionAttemptsPerWindow,
        globalRequestsPerWindow * ATTEMPTS_PER_REQUEST,
      ),
    },
    maxFreeBuyers:
      limits.maxFreeBuyersPerDay ?? FREE_EXECUTION_ADMISSION.maxBuyers,
    maxSessions: limits.maxSessions ?? BATCH_SESSION_DEFAULTS.maxSessions,
    ...(limits.sessionWindow !== undefined && {
      sessionWindow: limits.sessionWindow,
    }),
    longRequests: limits.longRequests ?? true,
  };
}

export function readLimits(
  value: unknown,
  path: ConfigPath,
  issues: IssueList,
  offers: Offers = 1,
): NodeLimits | undefined {
  const section = table(value, path, issues);
  if (!section) return undefined;
  const mark = issues.mark();
  const read: NodeLimits = {};
  for (const [key, field] of Object.entries(LIMIT_KEYS) as [
    keyof typeof LIMIT_KEYS,
    (typeof LIMIT_KEYS)[keyof typeof LIMIT_KEYS],
  ][])
    read[field] = optional(section, key, path, (item, at) =>
      readLimit(
        item,
        at,
        issues,
        SELLER_LIMIT_CEILINGS[field],
        field === 'sessionWindow' ? 2 : 1,
      ),
    );
  read.longRequests = optional(section, LONG_REQUESTS_KEY, path, (item, at) =>
    flag(item, at, issues),
  );
  unknownKeys(
    section,
    path,
    [...Object.keys(LIMIT_KEYS), LONG_REQUESTS_KEY],
    issues,
  );
  if (!issues.cleanSince(mark)) return undefined;
  const requests = requestsAtOnce(read.maxConcurrentRequests, offers);
  const effective = sellerLimits(read, offers).transport;
  if (
    (read.maxConcurrentRequests !== undefined || hasOfferLimit(offers)) &&
    requests > 1 &&
    effective.maxConnections <
      Math.min(requests, BATCH_SESSION_DEFAULTS.maxSessions) *
        MIN_CONNECTIONS_PER_SLOT
  )
    return issues.add(NODE_CONFIG_ISSUE_CODES.INVALID_LIMIT, [
      ...path,
      read.maxConnections === undefined
        ? 'global_requests_per_minute'
        : 'max_connections',
    ]);
  // Every connected buyer reserves its per-minute requests from the global budget, so the budget must
  // cover a full pool; otherwise later buyers are refused and one buyer can hold the whole budget.
  if (
    effective.maxConnections * effective.requestsPerWindow >
    effective.globalRequestsPerWindow
  )
    issues.add(NODE_CONFIG_ISSUE_CODES.INVALID_LIMIT, [
      ...path,
      BUDGET_KEYS.find((key) => section[key] !== undefined)!,
    ]);
  return withoutUndefined(read);
}

type Offers = number | readonly { maxConcurrentRequests?: number }[];
function hasOfferLimit(offers: Offers) {
  return (
    typeof offers !== 'number' &&
    offers.some((offer) => offer.maxConcurrentRequests !== undefined)
  );
}
function requestsAtOnce(limit: number | undefined, offers: Offers) {
  if (limit !== undefined) return limit;
  const total =
    typeof offers === 'number'
      ? offers
      : offers.reduce(
          (sum, offer) => sum + (offer.maxConcurrentRequests ?? 1),
          0,
        );
  return Math.min(total, BATCH_SESSION_DEFAULTS.maxSessions);
}

export function sellerCapacity(
  { maxConcurrentRequests: limit, transport }: SellerLimits,
  offers: Offers = 1,
) {
  const requests = requestsAtOnce(limit, offers);
  const shared =
    limit !== undefined ||
    hasOfferLimit(offers) ||
    (typeof offers === 'number' ? offers : offers.length) > requests;
  return {
    perOffer: limit ?? 1,
    slots: shared ? new GenerationSlots(requests) : undefined,
    requests,
    paidStreams: requests,
    operations:
      requests > 1
        ? Math.min(transport.maxConcurrent, CONTROL_CAPACITY.connections)
        : 1,
  };
}
