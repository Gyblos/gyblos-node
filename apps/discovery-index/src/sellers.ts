// Owns GET /v1/sellers: strict query parsing, deterministic paging and a size-bounded page body.
// Signed envelopes are embedded byte-for-byte as published; ranking is the buyer's job.
import { SELLER_HTTPS, SELLER_POLICY } from '@gyblos/protocol/constants';
import { controlIdentifier } from '@gyblos/protocol/control-validation';
import { HTTPS_PEER } from '@gyblos/protocol/https-peer';

import { DISCOVERY_INDEX_LIMITS, INDEX_ERRORS } from './constants';
import { indexFail, protocolStep } from './errors';
import type { DiscoveryStorage, SellerCursor, SellerQuery } from './storage';
import { parseTransport } from './transport';

const QUERY_KEYS: ReadonlySet<string> = new Set([
  'model',
  'limit',
  'cursor',
  SELLER_POLICY.query,
  SELLER_HTTPS.transport,
]);
const LIMIT = new RegExp(
  `^[1-9][0-9]{0,${DISCOVERY_INDEX_LIMITS.maxLimitDigits - 1}}$`,
);
// The last NodeId of the previous page.
const CURSOR = /^[0-9a-f]{64}$/;

export type SellersQuery = Omit<SellerQuery, 'now'> & {
  includePolicy?: boolean;
};

function invalidQuery(): never {
  return indexFail(INDEX_ERRORS.INVALID_QUERY);
}

function parseCursor(value: string): SellerCursor {
  if (!CURSOR.test(value)) invalidQuery();
  return { nodeId: value };
}

// Missing/malformed model, malformed limit or cursor, unknown or repeated parameters: 400.
export async function parseSellersQuery(url: string): Promise<SellersQuery> {
  const params = new URL(url).searchParams;
  for (const key of new Set(params.keys()))
    if (!QUERY_KEYS.has(key) || params.getAll(key).length !== 1) invalidQuery();
  const model = await protocolStep(
    () => controlIdentifier(params.get('model')),
    () => INDEX_ERRORS.INVALID_QUERY,
  );
  let limit: number = DISCOVERY_INDEX_LIMITS.defaultSellers;
  const requested = params.get('limit');
  if (requested !== null) {
    if (!LIMIT.test(requested)) invalidQuery();
    limit = Math.min(Number(requested), DISCOVERY_INDEX_LIMITS.maxSellers);
  }
  const cursor = params.get('cursor');
  const policy = params.get(SELLER_POLICY.query);
  if (policy !== null && policy !== SELLER_POLICY.requested) invalidQuery();
  const transport = parseTransport(params.get(SELLER_HTTPS.transport));
  return {
    model,
    limit,
    after: cursor === null ? null : parseCursor(cursor),
    ...(policy && { includePolicy: true }),
    ...(transport && { transport }),
  };
}

interface PageItem {
  text: string;
  nodeId: string;
}

// Stops before `limit` entries or the byte cap and returns the cursor of the last included entry.
export async function sellersPage(
  storage: DiscoveryStorage,
  query: SellersQuery,
  now: number,
  maxResponseBytes: number,
): Promise<string> {
  const rows = await storage.list({ ...query, now, limit: query.limit + 1 });
  const encoder = new TextEncoder();
  const items: PageItem[] = [];
  let size = DISCOVERY_INDEX_LIMITS.responseFramingBytes;
  let next: string | null = null;
  for (const row of rows) {
    if (query.transport === HTTPS_PEER.scheme && !row.httpsProof) continue;
    const policy =
      query.includePolicy && row.policy
        ? `,"policy":${JSON.stringify(row.policy)}`
        : '';
    const route =
      query.transport && row.httpsProof
        ? ',"httpsProof":' + JSON.stringify(row.httpsProof)
        : '';
    const text = `{"catalog":${row.catalogJson},"presence":${row.presenceJson}${policy}${route}}`;
    const bytes = encoder.encode(text).byteLength + 1;
    const last = items.at(-1);
    if (items.length === query.limit || size + bytes > maxResponseBytes) {
      next = last ? last.nodeId : null;
      break;
    }
    items.push({ text, nodeId: row.nodeId });
    size += bytes;
  }
  const sellers = items.map((item) => item.text).join(',');
  return `{"sellers":[${sellers}],"next":${JSON.stringify(next)},"generatedAt":${now}}`;
}
