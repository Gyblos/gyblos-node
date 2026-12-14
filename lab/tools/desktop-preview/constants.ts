// Visual-fixture settings only; never operator configuration, credentials or payment permission.
export const PREVIEW_DENSITY = {
  COMPACT: 'compact',
  COMFORTABLE: 'comfortable',
} as const;
export const PREVIEW_NETWORK = {
  TESTNET: 'Testnet',
  MAINNET: 'Mainnet',
} as const;

export const PREVIEW_QUERY = {
  NETWORK: 'network',
  NETWORK_MAINNET: 'mainnet',
  TESTNET: 'testnet',
  TESTNET_HIDDEN: 'hidden',
} as const;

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
  weekDays: 7,
  percentScale: 100,
  dayMs: 86400000,
  minuteMs: 60000,
  replyDelayMs: 1400,
  balanceCheckDelayMs: 10000,
  copyFeedbackMs: 2000,
  updateDownloadMs: 2400,
  updateDownloadTickMs: 100,
  updatePinnedPercent: 42,
  priceScale: 1_000_000,
  medianMinOffers: 3,
  title: 'Gyblos · Design preview · Example data',
  host: '127.0.0.1',
  port: 5196,
} as const;

export const PREVIEW_FOOTER = {
  QUERY: 'footer',
  AVAILABLE: 'available',
  DOWNLOADING: 'downloading',
  READY: 'ready',
  FAILED: 'failed',
} as const;
export const PREVIEW_PROMPT = {
  QUERY: 'prompt',
  APPLICATIONS: 'applications',
} as const;
export const PREVIEW_INSTALL = {
  SOURCE_QUERY: 'source',
  INSTALLED_QUERY: 'installed',
  SOURCE: {
    APPLICATIONS: 'applications',
    DISK_IMAGE: 'disk-image',
    TRANSLOCATED: 'translocated',
    OTHER: 'other',
  },
  INSTALLED: {
    NONE: 'none',
    OLDER: 'older',
    CURRENT: 'current',
    RUNNING: 'running',
    RUNNING_OLDER: 'running-older',
  },
} as const;
export const INSTALL_ACTION = {
  NONE: 'none',
  MOVE: 'move',
  OPEN_INSTALLED: 'open-installed',
  QUIT_OLDER_FIRST: 'quit-older-first',
} as const;

export const PREVIEW_CHANNELS = {
  QUERY: 'channels',
  OFF: 'off',
  DEPOSIT: 'deposit',
} as const;

export const PREVIEW_REPORT_BUG = {
  URL: 'https://github.com/Gyblos/gyblos-node/issues/new',
  TEMPLATE: 'bug_report.yml',
  VERSION_FIELD: 'revision',
  LABEL: 'Report a bug on GitHub',
} as const;
export const PREVIEW_POOL = {
  QUERY: 'pool',
  EMPTY: 'empty',
  SEVERAL: 'several',
  RETURNING: 'returning',
  ACTION: 'action',
  CLOSING: 'closing',
  MAX_QUERY: 'max-channels',
  MAX_DEFAULT: 5,
  MAX_LIMIT: 16,
  FEE_LAMPORTS: 10_000,
  REVIEW_RECOVER: 'recover',
  REVIEW_CLOSE: 'close',
  CLOSE_QUERY: 'close',
  CLOSE_NO_ANSWER: 'no-answer',
  CLOSE_MS: 1500,
  RETURNED_VISIBLE_MINUTES: 24 * 60,
  EXPLORER_ADDRESS_URL: 'https://explorer.gyblos.com/addresses/',
  EXPLORER_SELLER_URL: 'https://explorer.gyblos.com/sellers/',
  UNCERTAIN_DOCS_URL: 'https://docs.gyblos.com/en/buyers/desktop-app#channels',
  CLOSE_DOCS_URL:
    'https://docs.gyblos.com/en/buyers/payment-channel-settings#close-a-channel',
} as const;
export const PREVIEW_CHANNEL_STATE = {
  OPENING: 'opening',
  OPEN: 'open',
  EXPIRING: 'expiring',
  EXPIRED: 'expired',
  RETURNING: 'returning',
  CLOSED: 'closed',
  UNCERTAIN: 'uncertain',
  NEEDS_SOL: 'needs-sol',
  CLOSING: 'closing',
  NO_ANSWER: 'no-answer',
} as const;
export type PreviewChannelState =
  (typeof PREVIEW_CHANNEL_STATE)[keyof typeof PREVIEW_CHANNEL_STATE];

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

export const PREVIEW_WALLET_ACCESS = {
  QUERY: 'wallet-access',
  DENIED: 'denied',
} as const;

export const PREVIEW_PAID_STATE = {
  WALLET_LOCKED: 'wallet-locked',
  SELLER_CANNOT_OPEN: 'seller-cannot-open',
  NOT_ENOUGH_USDC: 'not-enough-usdc',
  OPENING: PREVIEW_CHANNEL_STATE.OPENING,
  CONNECTION_LOST: 'connection-lost',
  UNCERTAIN: PREVIEW_CHANNEL_STATE.UNCERTAIN,
  OS_DENIED: 'os-denied',
} as const;

export type PreviewPaidState =
  (typeof PREVIEW_PAID_STATE)[keyof typeof PREVIEW_PAID_STATE];

export const PREVIEW_PAID_REVIEW = 'paid-';

export const PREVIEW_MODEL_LIST = {
  QUERY: 'models',
  LOADING: 'loading',
  REFRESHING: 'refreshing',
  READY: 'ready',
  SKELETON_ROWS: 5,
} as const;

export const PREVIEW_PREOPEN = {
  QUERY: 'preopen',
  OPENING: PREVIEW_CHANNEL_STATE.OPENING,
  READY: 'ready',
} as const;

export const PREVIEW_CHAT_MODEL = {
  QUERY: 'chat-model',
  PAID: 'paid',
} as const;

export const PREVIEW_ANSWER = {
  INPUT_TOKENS: 1000n,
  OUTPUT_TOKENS: 500n,
  MTOK: 1_000_000n,
  ANSWER_STEP: 100,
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
  maxChannels: number;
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
  FOLDERS: ['Documents', 'USB drive'],
  DELAY_MS: 900,
  ADDRESS: 'GybPrev1ewWa11etExamp1eAddress7xQ9mKz3',
} as const;

export const PREVIEW_PRIVATE_KEY = {
  QUERY: 'private-key',
  OPEN: 'open',
  SYNTHETIC:
    '5TS3WkgWtDrFbGEEdmrnjo9yqWNfLU5g6QstaBmfQa98hRhyHfc1JDpD4J1m4YvTzL9QA3fksxAnTdkZqVC9NV6y',
  SYNTHETIC_ADDRESS: '8ffpa9KtdEn9ke65yenvDhr8aX29C6iUvx9RANm9MKxM',
} as const;
