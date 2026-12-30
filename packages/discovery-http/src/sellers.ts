// Fetches seller candidates from an untrusted HTTP index and re-verifies every signed record locally.
// It must not rank, persist or vouch for owners: badges, stats and owner↔NodeId checks stay with the buyer.
import type { KnownSeller } from '@gyblos/core/seller-selection';
import {
  PUBLIC_RECORD_KINDS,
  PUBLIC_RECORD_LIMITS,
  SELLER_HTTPS,
  SELLER_POLICY,
} from '@gyblos/protocol/constants';
import { ControlError } from '@gyblos/protocol/control-validation';
import { HTTPS_PEER } from '@gyblos/protocol/https-peer';
import {
  hasIrohMarker,
  verifiedSellerHttpsOrigin,
  type DiscoveryTransport,
} from '@gyblos/protocol/https-route';
import { parsePublicV2, verifyPublicV2 } from '@gyblos/protocol/public-v2';
import {
  verifiedSellerPolicy,
  type SellerPolicy,
} from '@gyblos/protocol/seller-policy';

import {
  DISCOVERY_ERROR_CODES,
  DISCOVERY_LIMITS,
  DISCOVERY_PATHS,
  HTTP_STATUS,
  STATUS_ERROR_MAP,
} from './constants';
import { discoveryFail } from './errors';
import {
  failStatus,
  indexUrl,
  isPlainObject,
  readJson,
  timeoutOf,
  withDeadline,
  type DiscoveryFetch,
} from './http';

// Shaped for selectSellers: the caller adds `badge` and `openChannel` to form a KnownSeller.
export type DiscoveredSeller = Pick<KnownSeller, 'catalog'> & {
  presence: NonNullable<KnownSeller['presence']>;
  withdrawal: null;
  policy?: SellerPolicy;
  httpsOrigin?: string;
  irohAvailable?: boolean;
};

export interface FetchSellersInput {
  baseUrl: string;
  model: string;
  fetch: DiscoveryFetch;
  // Clock used to check record lifetimes once the response has been read.
  now: () => number;
  timeoutMs?: number;
  signal?: AbortSignal;
  limit?: number;
  cursor?: string;
  includePolicy?: boolean;
  https?: boolean;
  auto?: boolean;
  // The caller's persisted high-water sequence for a NodeId (shared by all record kinds), if any.
  // Entries whose presence sequence is at or below it are dropped as replays.
  lastSequence?: (nodeId: string) => number | undefined;
}

export interface FetchSellersResult {
  sellers: DiscoveredSeller[];
  // Entries the index returned that failed local verification, did not list the model, were at
  // or below the caller's lastSequence, or lost to a higher-sequence entry for the same NodeId.
  dropped: number;
  next: string | null;
  generatedAt: number;
}

const MODEL_PATTERN =
  /^[a-zA-Z0-9][a-zA-Z0-9._:-]*(?:\/[a-zA-Z0-9][a-zA-Z0-9._:-]*)*$/;
const CURSOR_PATTERN = /^[A-Za-z0-9._~-]+$/;
const RESPONSE_KEYS = ['sellers', 'next', 'generatedAt'] as const;
const ENTRY_KEYS = ['catalog', 'presence'] as const;
const HTTPS_ENTRY_KEYS = [...ENTRY_KEYS, 'httpsProof'] as const;

function checkTransport({
  https,
  auto,
}: Pick<FetchSellersInput, 'https' | 'auto'>): DiscoveryTransport | undefined {
  if (
    (https !== undefined && typeof https !== 'boolean') ||
    (auto !== undefined && typeof auto !== 'boolean') ||
    (auto && https)
  )
    return discoveryFail(DISCOVERY_ERROR_CODES.INVALID_INPUT);
  if (auto) return SELLER_HTTPS.auto;
  return https ? HTTPS_PEER.scheme : undefined;
}

function transportQuery(
  transport: DiscoveryTransport | undefined,
  separator: '?' | '&',
) {
  return transport ? separator + SELLER_HTTPS.transport + '=' + transport : '';
}

function checkModel(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length > PUBLIC_RECORD_LIMITS.maxIdentifierCharacters ||
    !MODEL_PATTERN.test(value)
  )
    return discoveryFail(DISCOVERY_ERROR_CODES.INVALID_INPUT);
  return value;
}

function isCursor(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= DISCOVERY_LIMITS.maxCursorCharacters &&
    CURSOR_PATTERN.test(value)
  );
}

function checkLimit(value: unknown): number {
  if (value === undefined) return DISCOVERY_LIMITS.defaultSellers;
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > DISCOVERY_LIMITS.maxSellers
  )
    return discoveryFail(DISCOVERY_ERROR_CODES.INVALID_INPUT);
  return value;
}

function sellersQuery(model: string, limit: number, cursor?: string) {
  let query = `?model=${encodeURIComponent(model)}`;
  query += `&limit=${encodeURIComponent(limit)}`;
  if (cursor !== undefined) query += `&cursor=${encodeURIComponent(cursor)}`;
  return query;
}

interface SellersPage {
  sellers: unknown[];
  next: string | null;
  generatedAt: number;
}

function checkPage(value: unknown, maxSellers: number): SellersPage {
  if (!isPlainObject(value, RESPONSE_KEYS))
    return discoveryFail(DISCOVERY_ERROR_CODES.MALFORMED_RESPONSE);
  const { sellers, next, generatedAt } = value;
  if (
    !Array.isArray(sellers) ||
    sellers.length > maxSellers ||
    (next !== null && !isCursor(next)) ||
    typeof generatedAt !== 'number' ||
    !Number.isSafeInteger(generatedAt) ||
    generatedAt < 0
  )
    return discoveryFail(DISCOVERY_ERROR_CODES.MALFORMED_RESPONSE);
  return { sellers, next, generatedAt };
}

type LastSequence = (nodeId: string) => number | undefined;

interface VerifyContext {
  includePolicy?: boolean;
  model: string;
  now: number;
  transport: DiscoveryTransport | undefined;
  lastSequence: LastSequence | undefined;
}

// Asks the caller for its high-water mark; a malformed answer is a caller bug, not index data.
function knownSequence(context: VerifyContext, nodeId: string) {
  const known = context.lastSequence?.(nodeId);
  if (
    known !== undefined &&
    (typeof known !== 'number' || !Number.isSafeInteger(known) || known < 0)
  )
    return discoveryFail(DISCOVERY_ERROR_CODES.INVALID_INPUT);
  return known;
}

// Returns null for any entry that fails protocol verification; unexpected errors propagate.
async function verifyEntry(
  entry: unknown,
  context: VerifyContext,
): Promise<DiscoveredSeller | null> {
  const { model, now, transport } = context;
  const routed =
    transport === HTTPS_PEER.scheme ||
    (transport === SELLER_HTTPS.auto &&
      typeof entry === 'object' &&
      entry !== null &&
      Object.hasOwn(entry, 'httpsProof'));
  const keys = routed ? HTTPS_ENTRY_KEYS : ENTRY_KEYS;
  if (
    !isPlainObject(entry, keys) &&
    !(
      context.includePolicy &&
      isPlainObject(entry, [...keys, SELLER_POLICY.query])
    )
  )
    return null;
  try {
    const signed = entry.catalog;
    if (
      !isPlainObject(signed, ['record', 'signature']) ||
      typeof signed.signature !== 'string'
    )
      return null;
    const claimed = parsePublicV2(signed.record);
    const trust = { owner: claimed.owner, nodeId: claimed.nodeId, now };
    const catalog = await verifyPublicV2(signed, trust);
    if (
      catalog.kind !== PUBLIC_RECORD_KINDS.CATALOG ||
      !catalog.models.some((listing) => listing.modelId === model)
    )
      return null;
    // The presence is the entry's highest sequence (it must exceed its catalog's).
    const presence = await verifyPublicV2(entry.presence, {
      ...trust,
      catalog,
      lastSequence: knownSequence(context, catalog.nodeId),
    });
    if (presence.kind !== PUBLIC_RECORD_KINDS.PRESENCE) return null;
    const policy = context.includePolicy
      ? await verifiedSellerPolicy(
          { record: catalog, signature: signed.signature },
          entry.policy,
        )
      : undefined;
    const listing = {
      catalog,
      presence,
      withdrawal: null,
      ...(policy && { policy }),
    };
    if (!routed) return listing;
    if (
      typeof entry.httpsProof !== 'string' ||
      !isPlainObject(entry.presence, ['record', 'signature']) ||
      typeof entry.presence.signature !== 'string'
    )
      return null;
    const httpsOrigin = await verifiedSellerHttpsOrigin(
      { record: presence, signature: entry.presence.signature },
      entry.httpsProof,
    );
    return httpsOrigin
      ? {
          ...listing,
          httpsOrigin,
          ...(hasIrohMarker(entry.httpsProof) && { irohAvailable: true }),
        }
      : null;
  } catch (error) {
    if (error instanceof ControlError) return null;
    throw error;
  }
}

// Whether `candidate` is a newer listing of its NodeId than `held`: catalog sequence, then presence.
export function supersedes(
  candidate: DiscoveredSeller,
  held: DiscoveredSeller,
) {
  return (
    candidate.catalog.sequence > held.catalog.sequence ||
    (candidate.catalog.sequence === held.catalog.sequence &&
      candidate.presence.sequence > held.presence.sequence)
  );
}

// One seller per NodeId: the highest catalog (then presence) sequence wins, in first-seen position.
async function verifyPage(page: SellersPage, context: VerifyContext) {
  const sellers: DiscoveredSeller[] = [];
  const positions = new Map<string, number>();
  let dropped = 0;
  for (const entry of page.sellers) {
    const seller = await verifyEntry(entry, context);
    if (!seller) {
      dropped++;
      continue;
    }
    const position = positions.get(seller.catalog.nodeId);
    if (position === undefined) {
      positions.set(seller.catalog.nodeId, sellers.length);
      sellers.push(seller);
      continue;
    }
    dropped++;
    if (supersedes(seller, sellers[position]!)) sellers[position] = seller;
  }
  return { sellers, dropped, next: page.next, generatedAt: page.generatedAt };
}

export async function fetchSellers(
  input: FetchSellersInput,
): Promise<FetchSellersResult> {
  if (
    !input ||
    typeof input !== 'object' ||
    typeof input.now !== 'function' ||
    (input.includePolicy !== undefined &&
      typeof input.includePolicy !== 'boolean') ||
    (input.lastSequence !== undefined &&
      typeof input.lastSequence !== 'function')
  )
    discoveryFail(DISCOVERY_ERROR_CODES.INVALID_INPUT);
  const model = checkModel(input.model);
  const transport = checkTransport(input);
  const limit = checkLimit(input.limit);
  if (input.cursor !== undefined && !isCursor(input.cursor))
    discoveryFail(DISCOVERY_ERROR_CODES.INVALID_INPUT);
  const base = indexUrl(
    input.baseUrl,
    DISCOVERY_PATHS.sellers,
    sellersQuery(model, limit, input.cursor) +
      (input.includePolicy
        ? `&${SELLER_POLICY.query}=${SELLER_POLICY.requested}`
        : ''),
  );
  const request = {
    url: base + transportQuery(transport, '&'),
    init: { method: 'GET', headers: { accept: 'application/json' } },
    fetch: input.fetch,
    timeoutMs: timeoutOf(input.timeoutMs),
    signal: input.signal,
  };
  const { page, legacy } = await withDeadline(
    request,
    async (response, aborted, legacy) => {
      if (response.status === HTTP_STATUS.BAD_REQUEST)
        failStatus(response, DISCOVERY_ERROR_CODES.INVALID_QUERY);
      if (response.status !== HTTP_STATUS.OK)
        failStatus(
          response,
          STATUS_ERROR_MAP.get(response.status) ??
            DISCOVERY_ERROR_CODES.HTTP_STATUS,
        );
      const body = await readJson(
        response,
        DISCOVERY_LIMITS.maxSellersResponseBytes,
        aborted,
      );
      return { page: checkPage(body, limit), legacy };
    },
    transport === SELLER_HTTPS.auto ? base : undefined,
  );
  const now = input.now();
  if (!Number.isSafeInteger(now) || now < 0)
    discoveryFail(DISCOVERY_ERROR_CODES.INVALID_INPUT);
  return verifyPage(page, {
    model,
    now,
    includePolicy: input.includePolicy,
    transport: legacy ? undefined : transport,
    lastSequence: input.lastSequence,
  });
}

// Model names are discovery hints. The seller pages still verify each signed listing.
export async function fetchModels(
  input: Pick<
    FetchSellersInput,
    'baseUrl' | 'fetch' | 'timeoutMs' | 'signal' | 'https' | 'auto'
  >,
): Promise<string[]> {
  const requested = checkTransport(input);
  const base = indexUrl(input.baseUrl, DISCOVERY_PATHS.models);
  return withDeadline(
    {
      ...input,
      url: base + transportQuery(requested, '?'),
      init: { method: 'GET', headers: { accept: 'application/json' } },
      timeoutMs: timeoutOf(input.timeoutMs),
    },
    async (response, aborted, legacy) => {
      const transport = legacy ? undefined : requested;
      const keys = transport
        ? ['models', 'generatedAt', SELLER_HTTPS.transport]
        : ['models', 'generatedAt'];
      if (response.status !== HTTP_STATUS.OK)
        failStatus(
          response,
          STATUS_ERROR_MAP.get(response.status) ??
            DISCOVERY_ERROR_CODES.HTTP_STATUS,
        );
      const body = await readJson(
        response,
        DISCOVERY_LIMITS.maxSellersResponseBytes,
        aborted,
      );
      if (
        !isPlainObject(body, keys) ||
        (transport && body[SELLER_HTTPS.transport] !== transport) ||
        !Array.isArray(body.models)
      )
        return discoveryFail(DISCOVERY_ERROR_CODES.MALFORMED_RESPONSE);
      const names = new Set<string>();
      for (const row of body.models) {
        if (!isPlainObject(row, ['id', 'sellers']))
          return discoveryFail(DISCOVERY_ERROR_CODES.MALFORMED_RESPONSE);
        names.add(checkModel(row.id));
      }
      return [...names];
    },
    requested === SELLER_HTTPS.auto ? base : undefined,
  );
}
