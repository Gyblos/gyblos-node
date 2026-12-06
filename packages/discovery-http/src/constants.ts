// Owns the discovery client's canonical values: error codes, index wire codes, paths, HTTP statuses and bounds.
// It must not know signing, seller selection policy or the default index URL (config owns that).

export const DISCOVERY_ERROR_CODES = {
  INVALID_INPUT: 'DISCOVERY_INVALID_INPUT',
  INSECURE_URL: 'DISCOVERY_INSECURE_URL',
  NETWORK: 'DISCOVERY_NETWORK_FAILED',
  TIMEOUT: 'DISCOVERY_TIMEOUT',
  CANCELLED: 'DISCOVERY_CANCELLED',
  RESPONSE_TOO_LARGE: 'DISCOVERY_RESPONSE_TOO_LARGE',
  MALFORMED_RESPONSE: 'DISCOVERY_MALFORMED_RESPONSE',
  INVALID_QUERY: 'DISCOVERY_INVALID_QUERY',
  INVALID_RECORD: 'DISCOVERY_INVALID_RECORD',
  INVALID_SIGNATURE: 'DISCOVERY_INVALID_SIGNATURE',
  EXPIRED_RECORD: 'DISCOVERY_EXPIRED_RECORD',
  UNKNOWN_CATALOG: 'DISCOVERY_UNKNOWN_CATALOG',
  CATALOG_NETWORK_MISMATCH: 'DISCOVERY_CATALOG_NETWORK_MISMATCH',
  CATALOG_ASSET_MISMATCH: 'DISCOVERY_CATALOG_ASSET_MISMATCH',
  STALE_RECORD: 'DISCOVERY_STALE_RECORD',
  PUBLISH_NOT_ALLOWED: 'DISCOVERY_PUBLISH_NOT_ALLOWED',
  // Registration (POST /registrations): the invite is wrong, spent or expired; the NodeId has no 8004
  // registration; an operator revoked it; or the index refused the request's shape.
  INVITE_INVALID: 'DISCOVERY_INVITE_INVALID',
  IDENTITY_NOT_REGISTERED: 'DISCOVERY_IDENTITY_NOT_REGISTERED',
  NODE_REVOKED: 'DISCOVERY_NODE_REVOKED',
  REGISTRATION_REJECTED: 'DISCOVERY_REGISTRATION_REJECTED',
  RECORD_REJECTED: 'DISCOVERY_RECORD_REJECTED',
  // GitHub claims (POST /identity/github): the claim's shape or time was refused; it is not newer than
  // the one the index holds; the index does not know this NodeId as a seller.
  CLAIM_REJECTED: 'DISCOVERY_CLAIM_REJECTED',
  STALE_CLAIM: 'DISCOVERY_STALE_CLAIM',
  UNKNOWN_NODE: 'DISCOVERY_UNKNOWN_NODE',
  PROFILE_HELD: 'DISCOVERY_PROFILE_HELD',
  PAYLOAD_TOO_LARGE: 'DISCOVERY_PAYLOAD_TOO_LARGE',
  RATE_LIMITED: 'DISCOVERY_RATE_LIMITED',
  UNAVAILABLE: 'DISCOVERY_UNAVAILABLE',
  HTTP_STATUS: 'DISCOVERY_HTTP_STATUS',
} as const;

export type DiscoveryErrorCode =
  (typeof DISCOVERY_ERROR_CODES)[keyof typeof DISCOVERY_ERROR_CODES];

// Static `error` values sent by the index (contract v1); external wire identifiers.
export const INDEX_WIRE_ERRORS = {
  INVALID_RECORD: 'INVALID_RECORD',
  INVALID_SIGNATURE: 'INVALID_SIGNATURE',
  EXPIRED_RECORD: 'EXPIRED_RECORD',
  UNKNOWN_CATALOG: 'UNKNOWN_CATALOG',
  CATALOG_NETWORK_MISMATCH: 'CATALOG_NETWORK_MISMATCH',
  CATALOG_ASSET_MISMATCH: 'CATALOG_ASSET_MISMATCH',
  STALE_RECORD: 'STALE_RECORD',
  // The index refuses plain http; reachable only through a loopback http base URL.
  HTTPS_REQUIRED: 'HTTPS_REQUIRED',
  INVALID_REGISTRATION: 'INVALID_REGISTRATION',
  INVITE_INVALID: 'INVITE_INVALID',
  IDENTITY_NOT_REGISTERED: 'IDENTITY_NOT_REGISTERED',
  NODE_REVOKED: 'NODE_REVOKED',
  INVALID_CLAIM: 'INVALID_CLAIM',
  UNKNOWN_NODE: 'UNKNOWN_NODE',
  PROFILE_HELD: 'PROFILE_HELD',
  NO_PROFILE: 'NO_PROFILE',
} as const;

export const INDEX_ERROR_MAP: ReadonlyMap<string, DiscoveryErrorCode> = new Map(
  [
    [INDEX_WIRE_ERRORS.INVALID_RECORD, DISCOVERY_ERROR_CODES.INVALID_RECORD],
    [
      INDEX_WIRE_ERRORS.INVALID_SIGNATURE,
      DISCOVERY_ERROR_CODES.INVALID_SIGNATURE,
    ],
    [INDEX_WIRE_ERRORS.EXPIRED_RECORD, DISCOVERY_ERROR_CODES.EXPIRED_RECORD],
    [INDEX_WIRE_ERRORS.UNKNOWN_CATALOG, DISCOVERY_ERROR_CODES.UNKNOWN_CATALOG],
    [
      INDEX_WIRE_ERRORS.CATALOG_NETWORK_MISMATCH,
      DISCOVERY_ERROR_CODES.CATALOG_NETWORK_MISMATCH,
    ],
    [
      INDEX_WIRE_ERRORS.CATALOG_ASSET_MISMATCH,
      DISCOVERY_ERROR_CODES.CATALOG_ASSET_MISMATCH,
    ],
    [INDEX_WIRE_ERRORS.STALE_RECORD, DISCOVERY_ERROR_CODES.STALE_RECORD],
    [INDEX_WIRE_ERRORS.HTTPS_REQUIRED, DISCOVERY_ERROR_CODES.INSECURE_URL],
  ],
);

// The index's answers to a registration's 400 and 403; any other body is REGISTRATION_REJECTED.
export const REGISTRATION_ERROR_MAP: ReadonlyMap<string, DiscoveryErrorCode> =
  new Map([
    [
      INDEX_WIRE_ERRORS.INVALID_REGISTRATION,
      DISCOVERY_ERROR_CODES.REGISTRATION_REJECTED,
    ],
    [INDEX_WIRE_ERRORS.INVITE_INVALID, DISCOVERY_ERROR_CODES.INVITE_INVALID],
    [
      INDEX_WIRE_ERRORS.IDENTITY_NOT_REGISTERED,
      DISCOVERY_ERROR_CODES.IDENTITY_NOT_REGISTERED,
    ],
    [INDEX_WIRE_ERRORS.NODE_REVOKED, DISCOVERY_ERROR_CODES.NODE_REVOKED],
    [INDEX_WIRE_ERRORS.HTTPS_REQUIRED, DISCOVERY_ERROR_CODES.INSECURE_URL],
  ]);

// The index's answers to a GitHub claim's 400 and 403; any other body is CLAIM_REJECTED.
export const CLAIM_ERROR_MAP: ReadonlyMap<string, DiscoveryErrorCode> = new Map(
  [
    [INDEX_WIRE_ERRORS.INVALID_CLAIM, DISCOVERY_ERROR_CODES.CLAIM_REJECTED],
    [
      INDEX_WIRE_ERRORS.INVALID_SIGNATURE,
      DISCOVERY_ERROR_CODES.INVALID_SIGNATURE,
    ],
    [INDEX_WIRE_ERRORS.UNKNOWN_NODE, DISCOVERY_ERROR_CODES.UNKNOWN_NODE],
    [INDEX_WIRE_ERRORS.PROFILE_HELD, DISCOVERY_ERROR_CODES.PROFILE_HELD],
    [INDEX_WIRE_ERRORS.HTTPS_REQUIRED, DISCOVERY_ERROR_CODES.INSECURE_URL],
  ],
);

// A GitHub claim's states and reasons as the index reports them (apps/discovery-index GITHUB_CLAIM_*);
// external wire identifiers.
export const GITHUB_CLAIM_STATES = {
  PENDING: 'pending',
  VERIFIED: 'verified',
  LOST: 'lost',
} as const;
export type GithubClaimState =
  (typeof GITHUB_CLAIM_STATES)[keyof typeof GITHUB_CLAIM_STATES];
export const GITHUB_CLAIM_REASONS = {
  GIST_NOT_FOUND: 'GIST_NOT_FOUND',
  NODE_ID_MISSING: 'NODE_ID_MISSING',
  GITHUB_UNAVAILABLE: 'GITHUB_UNAVAILABLE',
  CHECK_DEFERRED: 'CHECK_DEFERRED',
} as const;
export type GithubClaimReason =
  (typeof GITHUB_CLAIM_REASONS)[keyof typeof GITHUB_CLAIM_REASONS];

export const DISCOVERY_PATHS = {
  records: '/records',
  sellers: '/sellers',
  models: '/models',
  registrations: '/registrations',
  uptime: '/uptime',
  githubIdentity: '/identity/github',
  profile: '/profile',
} as const;

// A beta invite as `gyblos index:invite` prints it, and a NodeId (lowercase hex of its Ed25519 key);
// the same shapes the index accepts (apps/discovery-index REGISTRATION).
export const REGISTRATION_FORMAT = {
  invite: /^gyb_[a-z2-7]{26}$/,
  nodeId: /^[0-9a-f]{64}$/,
} as const;

// The `status` of an accepted registration's body (apps/discovery-index REGISTRATION_STATUS.ACTIVE).
export const REGISTRATION_WIRE_STATUS = { ACTIVE: 'active' } as const;

// How the index answered an accepted registration: newly admitted (201), or admitted before (200).
export const REGISTRATION_RESULTS = {
  REGISTERED: 'registered',
  ALREADY_ACTIVE: 'already-active',
} as const;
export type RegistrationResult =
  (typeof REGISTRATION_RESULTS)[keyof typeof REGISTRATION_RESULTS];

export const HTTP_STATUS = {
  OK: 200,
  CREATED: 201,
  BAD_REQUEST: 400,
  FORBIDDEN: 403,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  TOO_MANY_REQUESTS: 429,
  SERVICE_UNAVAILABLE: 503,
} as const;

// Statuses mapped to one code whatever the body says; the body is never read for these.
export const STATUS_ERROR_MAP: ReadonlyMap<number, DiscoveryErrorCode> =
  new Map([
    [HTTP_STATUS.CONFLICT, DISCOVERY_ERROR_CODES.STALE_RECORD],
    [HTTP_STATUS.PAYLOAD_TOO_LARGE, DISCOVERY_ERROR_CODES.PAYLOAD_TOO_LARGE],
    [HTTP_STATUS.TOO_MANY_REQUESTS, DISCOVERY_ERROR_CODES.RATE_LIMITED],
    [HTTP_STATUS.SERVICE_UNAVAILABLE, DISCOVERY_ERROR_CODES.UNAVAILABLE],
  ]);

// Publishing adds `403 PUBLISH_NOT_ALLOWED`: the index does not accept this NodeId as a
// publisher (an allowlist). Reads keep the shared map, so a 403 there stays HTTP_STATUS.
export const PUBLISH_STATUS_ERROR_MAP: ReadonlyMap<number, DiscoveryErrorCode> =
  new Map([
    ...STATUS_ERROR_MAP,
    [HTTP_STATUS.FORBIDDEN, DISCOVERY_ERROR_CODES.PUBLISH_NOT_ALLOWED],
  ]);

// A registration's 409 means nothing, so it keeps HTTP_STATUS rather than the reads' STALE_RECORD.
export const REGISTRATION_STATUS_ERROR_MAP: ReadonlyMap<
  number,
  DiscoveryErrorCode
> = new Map(
  [...STATUS_ERROR_MAP].filter(([status]) => status !== HTTP_STATUS.CONFLICT),
);

export const DISCOVERY_LIMITS = {
  // Sellers response cap (index caps at about 1 MiB) plus headroom for JSON framing.
  maxSellersResponseBytes: 1_100_000,
  maxPublishResponseBytes: 4_096,
  maxRegistrationResponseBytes: 4_096,
  // One NodeId's uptime report: three windows and a few timestamps.
  maxUptimeResponseBytes: 4_096,
  // Uptime windows the index reports (1, 7 and 30 days today); more is malformed.
  maxUptimeWindows: 8,
  // A GitHub claim answer or view: a few short fields.
  maxClaimResponseBytes: 4_096,
  // The longest CHECK_DEFERRED wait the index can ask for (its per-NodeId fetch interval).
  maxRetryAfterSeconds: 3_600,
  maxTimeMs: 8.64e15,
  // A canonical public v2 record may reach 32 KiB; 2 KiB more covers the envelope (same cap as the index).
  maxPublishBodyBytes: 34_816,
  defaultSellers: 50,
  maxSellers: 200,
  maxCursorCharacters: 512,
  defaultTimeoutMs: 10_000,
  maxTimeoutMs: 120_000,
} as const;
