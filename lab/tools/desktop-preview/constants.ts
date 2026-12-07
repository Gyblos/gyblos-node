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
  UNDER: 'under',
  CAP: 'cap',
  READY_ATOMIC: 2_000_000,
  UNDER_ATOMIC: 400_000,
  ATOMIC_PER_USDC: 1_000_000,
} as const;

export const PREVIEW_NETWORK_EVENT = 'preview:network';
export const PREVIEW_RECOVERY = {
  QUERY: 'recovery',
  HALTED: 'halted',
  SOL_QUERY: 'sol',
  SOL_LOW: 'low',
  SELLER: 'BcCTMCyWh1GHxKTfavFh5tTJ1pRNwtkdiRnXH78MDEb',
  CHANNEL: '4a1MyY9afvdYYH3Ybqb82aNyYyH3D53zM4RcRVHzxjGf',
  SPENT_ATOMIC: 380_000,
  WAITED_MS: 180_000,
  SOL_READY_LAMPORTS: '20000000',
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
  halfYearMonths: 6,
  weekDays: 7,
  percentScale: 100,
  dayMs: 86400000,
  minuteMs: 60000,
  replyDelayMs: 1400,
  balanceCheckDelayMs: 10000,
  priceScale: 1_000_000,
  medianMinOffers: 3,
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

export const PREVIEW_CHANNELS = {
  QUERY: 'channels',
  OFF: 'off',
  DEPOSIT: 'deposit',
} as const;

export const PREVIEW_CHANNEL_DIALOG = {
  QUERY: 'channel-dialog',
  OPEN: 'open',
} as const;

export const PREVIEW_EXHAUSTED = {
  QUERY_KEY: 'exhausted',
  CONTINUE: 'continue',
  ASK: 'ask',
  STOP: 'stop',
} as const;
export type PreviewExhaustedChoice = Exclude<
  (typeof PREVIEW_EXHAUSTED)[keyof typeof PREVIEW_EXHAUSTED],
  typeof PREVIEW_EXHAUSTED.QUERY_KEY
>;
export const PREVIEW_CONTINUE = {
  QUERY: 'continue',
  DEFAULT_ATOMIC: 5 * PREVIEW_FUNDING.ATOMIC_PER_USDC,
} as const;
const PREVIEW_CONTINUED_TURN_ID = 'continued-turn';
export const PREVIEW_CONTINUED_TURN = {
  ID: PREVIEW_CONTINUED_TURN_ID,
  ANSWER_ID: PREVIEW_CONTINUED_TURN_ID + '-assistant',
} as const;
export const PREVIEW_EXHAUSTED_STATE = {
  CONTINUED: 'continued',
  LIMIT: 'limit',
  STOP: 'stop',
} as const;
export interface PreviewExhausted {
  state: (typeof PREVIEW_EXHAUSTED_STATE)[keyof typeof PREVIEW_EXHAUSTED_STATE];
  seller: string;
}
declare global {
  interface Window {
    previewExhausted?: PreviewExhausted;
  }
}

export const PREVIEW_WALLET_STATE = {
  QUERY: 'wallet-state',
  LOCKED: 'locked',
} as const;

export const PREVIEW_REFRESH = {
  QUERY: 'refresh',
  CHECKING: 'checking',
  ENOUGH: 'enough',
} as const;

export const PREVIEW_SHORT_WALLET = {
  BALANCE_ATOMIC: 200_000,
} as const;

export interface PreviewShortWallet {
  balanceAtomic: string;
  network: string;
  address: string;
  seller: string;
}
declare global {
  interface Window {
    previewShortWallet?: PreviewShortWallet;
  }
}

export interface PreviewSettings {
  freeFallback: boolean;
  showTestnet: boolean;
  sellerMode: string;
  promoCode: string;
  automaticChannels: boolean;
  channelDepositAtomic: string;
  whenExhausted: PreviewExhaustedChoice;
  continueAtomic: string;
}
declare global {
  interface Window {
    previewSettings?: PreviewSettings;
  }
}

export const PREVIEW_FAILURE = {
  SHARED: 'failed-turn',
  SHORT_WALLET: 'short-wallet',
  CONTINUED: 'continued',
  CONTINUE_LIMIT: 'continue-limit',
  STOP_CURRENT_CHANNEL: 'stop-current-channel',
  STOP: 'live-stop',
  SHARED_UNSENT: 'unsent-shared-review',
  DECLINED: 'declined-turn',
  EXPIRED: 'expired-quote',
  CLOSED: 'closed-channel',
  BINDING: 'seller-changed',
  OTHER_TURN: 'unbound-review',
  REVIEW_ERROR: 'review-error',
  INTERRUPTED: 'uncertain-turn',
  PARTIAL_LIMIT: 'partial-free-limit',
  EMPTY_LIMIT: 'empty-free-limit',
} as const;

export const PREVIEW_ONBOARDING = {
  QUERY: 'onboarding',
  NEW: 'new',
  EXISTING: 'existing',
  UNAVAILABLE: 'unavailable',
  VERIFY_QUERY: 'verify',
  VERIFY_FAIL: 'fail',
  DELAY_MS: 900,
  ADDRESS: 'GybPrev1ewWa11etExamp1eAddress7xQ9mKz3',
} as const;
