// Visual-fixture settings only; never operator configuration, credentials or payment permission.
import {
  REMOTE_ACCESS_ACTION,
  REMOTE_ACCESS_STATE,
} from '@gyblos/desktop/remote-access-model';

export const PREVIEW_DENSITY = {
  COMPACT: 'compact',
  COMFORTABLE: 'comfortable',
} as const;
export const PREVIEW_NETWORK = {
  TESTNET: 'Testnet',
  MAINNET: 'Mainnet',
} as const;

export const PREVIEW_REMOTE = REMOTE_ACCESS_STATE;
export const PREVIEW_REMOTE_ACTION = REMOTE_ACCESS_ACTION;
export const PREVIEW_REMOTE_SETUP = {
  CONFIGURED: 'configured',
  UNSET: 'unset',
} as const;
export const PREVIEW_BROWSER = {
  DOM_TIMEOUT_MS: 60000,
  DOM_MAX_BYTES: 2_000_000,
  DOM_ERROR_MAX_CHARS: 1000,
} as const;

export const PREVIEW_QUERY = {
  NETWORK: 'network',
  NETWORK_MAINNET: 'mainnet',
  TESTNET: 'testnet',
  TESTNET_HIDDEN: 'hidden',
  MODE: 'mode',
  SECTION: 'section',
  SETUP: 'setup',
} as const;
export const PREVIEW_USDC_ACTION = {
  UPDATE_LIMIT: 'update-limit',
} as const;

export const PREVIEW_MODE = {
  SOLO: 'solo',
  PORTAL: 'portal',
} as const;
export type PreviewMode = (typeof PREVIEW_MODE)[keyof typeof PREVIEW_MODE];
export const PORTAL_SECTION = {
  SHARING: 'sharing',
  KEYS: 'keys',
  USAGE: 'usage',
} as const;
export type PortalSection =
  (typeof PORTAL_SECTION)[keyof typeof PORTAL_SECTION];

export const PREVIEW_FUNDING = {
  READY: 'ready',
  CHECKING: 'checking',
  READY_ATOMIC: 2_000_000,
  ATOMIC_PER_USDC: 1_000_000,
} as const;
export const CHAT_FILTER = {
  ALL: 'All chats',
  UNREAD: 'Unread',
  PINNED: 'Pinned',
} as const;
export const CHAT_STATE = { RUNNING: 'running', UNREAD: 'unread' } as const;
export const PREVIEW = {
  platform: 'darwin',
  nodeStartupMs: 3000,
  nextVersion: '0.2.0',
  apiOnlyEvery: 3,
  chatBaseTokens: 182,
  chatTokenStep: 11,
  apiBaseTokens: 368,
  apiTokenStep: 23,
  halfYearMonths: 6,
  weekDays: 7,
  percentScale: 100,
  dayMs: 86400000,
  minuteMs: 60000,
  halfHourMs: 1800000,
  replyDelayMs: 1400,
  balanceCheckDelayMs: 10000,
  priceScale: 1_000_000,
  medianMinOffers: 3,
  replyCents: 10,
  paymentIdCharacters: 64,
  recordedCents: 20,
  sessionLimitCents: 500,
  voidEvery: 4,
  capturedCents: 30,
  referenceOffset: 10,
  referenceRadix: 16,
  referencePadding: 7,
  title: 'Gyblos · Design preview · Example data',
  host: '127.0.0.1',
  port: 5196,
  remoteStartMs: 2500,
  remotePollMs: 500,
  remoteUrl: 'https://example.com/v1',
  remoteInFlight: 2,
  routePollMs: 200,
  routePollCalls: 5,
  routePollTimeoutMs: 10000,
} as const;

export const PREVIEW_FAILURE = {
  SHARED: 'failed-turn',
  STOP: 'live-stop',
  SHARED_UNSENT: 'unsent-shared-review',
  DECLINED: 'declined-turn',
  EXPIRED: 'expired-quote',
  PAYPAL: 'paypal-turn',
  PAYPAL_PROMPT: 'paypal-invalid-question',
  CLOSED: 'closed-channel',
  BINDING: 'seller-changed',
  OTHER_TURN: 'unbound-review',
  REVIEW_ERROR: 'review-error',
  INTERRUPTED: 'uncertain-turn',
  PARTIAL_LIMIT: 'partial-free-limit',
  EMPTY_LIMIT: 'empty-free-limit',
} as const;
