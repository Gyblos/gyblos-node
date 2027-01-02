// Owns fixed desktop host and compatibility-probe values.
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import {
  BUYER_API,
  isChannelBlocker,
  type ChannelBlocker,
} from '@gyblos/protocol/buyer-api';
import { BUYER_KEY_CODES } from '@gyblos/protocol/buyer-api-keys';
import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  isNeverSentReason,
  NEVER_SENT_REASON,
  type NeverSentReason,
} from './never-sent';

export const CHAT_FAILURE = {
  KEY_REVIEW: BUYER_KEY_CODES.REVIEW,
  KEY_REVIEW_NOT_SENT: 'key-review-not-sent',
  DECLINED: SESSION_CODES.REQUEST_DECLINED,
  CUT_UNCHARGED: 'cut-uncharged',
  UNSERVED: 'unserved-uncharged',
  INTERRUPTED: 'interrupted-response',
  NOT_SENT: NEVER_SENT_REASON.NOT_SENT,
  STALE_OFFER: 'stale-seller-offer',
  FREE_LIMIT: FREE_EXECUTION_CODES.LIMIT,
  FREE_DAILY_CAP: FREE_EXECUTION_CODES.DAILY_CAP,
  FREE_BUYER_CAP: FREE_EXECUTION_CODES.BUYER_CAP,
  QUOTE_EXPIRED: PAID_EXECUTION_CODES.EXPIRED,
  TOKENIZER_UNAVAILABLE: BUYER_API.TOKENIZER_UNAVAILABLE,
  PEER: PAID_EXECUTION_CODES.PEER,
  CHANNEL_ASK: 'channel-ask',
  CHANNEL_STOP: 'channel-stop',
  CONTINUE_LIMIT: 'continue-limit',
  WELCOME_CREDIT: 'welcome-credit-turn',
  WALLET_SHORT: PAID_BUYER_CODES.INSUFFICIENT_WALLET_BALANCE,
} as const;
export type ChatFailureReason =
  | (typeof CHAT_FAILURE)[keyof typeof CHAT_FAILURE]
  | ChannelBlocker
  | NeverSentReason;
const UNCHARGED_FAILURES = [
  CHAT_FAILURE.DECLINED,
  CHAT_FAILURE.CUT_UNCHARGED,
  CHAT_FAILURE.UNSERVED,
] as const;
export type UnchargedFailure = (typeof UNCHARGED_FAILURES)[number];
export const isUnchargedFailure = (value: unknown): value is UnchargedFailure =>
  UNCHARGED_FAILURES.some((failure) => failure === value);
export function chatFailureReason(value: unknown) {
  if (isChannelBlocker(value)) return value;
  if (isNeverSentReason(value)) return value;
  return Object.values(CHAT_FAILURE).find((reason) => reason === value);
}

export const RESPONSE_METRICS = {
  MAX_DURATION_MS: 86_400_000,
  MS_PER_SECOND: 1000,
  MAX_AMOUNT_CHARACTERS: 64,
  PERCENT_SCALE: 100,
} as const;
export const RESPONSE_COST_UNIT = {
  USD: 'USD',
  USDC: 'USDC',
  ATOMIC: 'atomic units',
} as const;
export const RESPONSE_COST_KIND = {
  RECORDED: 'recorded',
  SETTLED: 'settled',
} as const;
export const AGENT_CLIENT = {
  OPENCODE: 'OpenCode',
  CODEX: 'Codex',
  PI: 'Pi',
  CLAUDE_CODE: 'Claude Code',
  OTHER: 'Other tool',
} as const;
export const PAYMENT_METHOD = {
  USDC: 'usdc',
} as const;
export type PaymentMethod =
  (typeof PAYMENT_METHOD)[keyof typeof PAYMENT_METHOD];

export const PROBE_STATUS = {
  WAITING: 'waiting',
  PASSED: 'passed',
  FAILED: 'failed',
} as const;
export const DESKTOP = {
  CHANNEL: 'desktop:probe',
  FINISH_ACK: 'desktop:probe-finished',
  TITLE: 'Gyblos',
  ICON_FILE: 'assets/brand/gyblos-icon.png',
  DEADLINE_MS: 15000,
  STARTUP_DEADLINE_MS: 20000,
  EXIT_DELAY_MS: 300,
  SESSION_CLEANUP_ATTEMPTS: 4,
  SESSION_CLEANUP_RETRY_MS: 100,
  SESSION_CLEANUP_LOCK_CODES: ['EBUSY', 'EPERM', 'ENOTEMPTY'],
  WIDTH: 1000,
  HEIGHT: 740,
  MIN_WIDTH: 584,
  MIN_HEIGHT: 560,
  CYCLES: 2,
  MAX_BYTES: 64,
  PAYLOAD: 'gyblos-desktop-loopback-probe',
  SMOKE_FLAG: '--smoke',
} as const;

export const DESKTOP_VERSION = {
  CHANNEL: 'desktop:version',
  MAX_CHARACTERS: 128,
} as const;

export const WINDOW_PLATFORM = {
  MAC: 'darwin',
  LINUX: 'linux',
  WEB: 'web',
} as const;
export const WINDOW_CHROME = {
  HEIGHT: 44,
  TRAFFIC_LIGHT_X: 16,
  TRAFFIC_LIGHT_Y: 15,
  OVERLAY_COLOR: '#00000000',
  // Neutral control glyphs remain legible against both approved app themes.
  OVERLAY_SYMBOL: '#808080',
} as const;

export const STARTUP_WINDOW = {
  WIDTH: 420,
  HEIGHT: 250,
  QUERY: 'startup',
  QUERY_VALUE: '1',
  BARS: 20,
  SETUP_HEIGHT: 420,
} as const;

export const STARTUP_PROGRESS = {
  STATUS_CHANNEL: 'desktop:startup-status',
  CHANGED_CHANNEL: 'desktop:startup-progress',
  STEPS: 2,
  MIN: 0,
  MAX: 100,
} as const;

export const LOCAL_NODE_STATE = {
  STARTING: 'starting',
  READY: 'ready',
  STOPPING: 'stopping',
  STOPPED: 'stopped',
  ERROR: 'error',
} as const;
export const LOCAL_NODE = {
  STATUS_CHANNEL: 'desktop:node-status',
  RETRY_CHANNEL: 'desktop:node-retry',
  READY: 'node:ready',
  STOP: 'node:stop',
  START_TIMEOUT_MS: 15000,
  STOP_TIMEOUT_MS: 5000,
  POLL_MS: 600,
} as const;

// Local activity is descriptive metadata, never payment authority.
export const DESKTOP_ACTIVITY = {
  DISPLAY_ID_CHARACTERS: 6,
} as const;

export const CHAT_STORAGE = {
  VERSION: 1,
  LOAD_CHANNEL: 'desktop:conversations:load',
  SAVE_CHANNEL: 'desktop:conversations:save',
  STATUS_CHANNEL: 'desktop:conversations:status',
  MAX_CONVERSATIONS: 200,
  MAX_MESSAGES: 5000,
  MAX_TEXT_CHARACTERS: 1_000_000,
  MAX_TITLE_CHARACTERS: 512,
  MAX_MODEL_CHARACTERS: 512,
  MAX_BYTES: 16_777_216,
  POLL_MS: 500,
  LOAD_TIMEOUT_MS: 2000,
  ID_PATTERN: /^[A-Za-z0-9._:-]{1,128}$/,
  PAYMENT_SESSION_ID_PATTERN: /^[a-f0-9]{64}$/,
} as const;
export const SELLER_NODE_ID_PATTERN = /^[0-9a-f]{64}$/;
export const CHAT_STORAGE_STATE = {
  LOADING: 'loading',
  SAVING: 'saving',
  PINS_UNAVAILABLE: 'pins-unavailable',
  SAVED: 'saved',
  UNAVAILABLE: 'unavailable',
} as const;

export type ChatArchiveState =
  (typeof CHAT_STORAGE_STATE)[keyof typeof CHAT_STORAGE_STATE];

export const SECRET_CLIPBOARD = {
  CLEAR_AFTER_MS: 30_000,
  RELEASE_CHANNEL: 'desktop:secret-clipboard-release',
} as const;

export const DESKTOP_UPDATE = {
  CHANNEL: 'desktop:update',
  STATUS: 'status',
  INSTALL: 'install',
  RESTART: 'restart',
  OPEN: 'open',
  PHASE: {
    IDLE: 'idle',
    DOWNLOADING: 'downloading',
    READY: 'ready',
    FAILED: 'failed',
  },
  FAILURE: {
    DOWNLOAD: 'download',
    VERIFY: 'verify',
    NOT_IN_APPLICATIONS: 'not-in-applications',
    NOT_WRITABLE: 'not-writable',
  },
  LATEST: 'https://api.github.com/repos/Gyblos/gyblos-node/releases/latest',
  PAGE: 'https://github.com/Gyblos/gyblos-node/releases/tag/v',
  ASSET_BASE: 'https://github.com/Gyblos/gyblos-node/releases/download/v',
  ASSET_HOSTS: [
    'github.com',
    'objects.githubusercontent.com',
    'release-assets.githubusercontent.com',
  ],
  APPLICATIONS: '/Applications',
  APP_NAME: 'Gyblos.app',
  APP_PATH: '/Applications/Gyblos.app',
  BUNDLE_ID: 'com.gyblos.desktop',
  REQUIREMENT:
    'anchor apple generic and identifier "com.gyblos.desktop" and certificate leaf[subject.OU] = "4C8PN44PYA"',
  CHECK_INTERVAL_MS: 300000,
  PROGRESS_INTERVAL_MS: 250,
  TIMEOUT_MS: 3000,
  DOWNLOAD_TIMEOUT_MS: 900000,
  COMMAND_TIMEOUT_MS: 120000,
  COMMAND_MAX_BUFFER: 1048576,
  CHECKSUM_MAX_BYTES: 1024,
  PROGRESS: {
    SCALE: 100,
    BEFORE_DONE: 99,
  },
  REDIRECT_STATUS: [301, 302, 303, 307, 308],
  MAX_ARCHIVE_BYTES: 536870912,
  MAX_REDIRECTS: 5,
  MAX_BYTES: 262144,
  MAX_VERSION: 128,
} as const;

const APPLICATIONS_BUNDLE_NAME = 'Gyblos.app';

export const INSTALL_LOCATION = {
  PROMPT_CHANNEL: 'desktop:install-location:prompt',
  RUN_CHANNEL: 'desktop:install-location:run',
  DISMISS_CHANNEL: 'desktop:install-location:dismiss',
  BUNDLE_NAME: APPLICATIONS_BUNDLE_NAME,
  APPLICATIONS_BUNDLE: `/Applications/${APPLICATIONS_BUNDLE_NAME}`,
  PLUTIL: '/usr/bin/plutil',
  PS: '/bin/ps',
  COMMAND_TIMEOUT_MS: 2000,
  DIAGNOSTICS: {
    COMPONENT: 'desktop-install-location',
    OPERATION: 'install',
    PHASE: { PROBE: 'probe', MOVE: 'move', OPEN: 'open' },
    CODE: {
      PROBE_FAILED: 'INSTALL_LOCATION_PROBE_FAILED',
      MOVE_FAILED: 'INSTALL_LOCATION_MOVE_FAILED',
      OPEN_FAILED: 'INSTALL_LOCATION_OPEN_FAILED',
    },
  },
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
  ACTION: {
    NONE: 'none',
    MOVE: 'move',
    OPEN_INSTALLED: 'open-installed',
    QUIT_OLDER_FIRST: 'quit-older-first',
  },
} as const;

export const DESKTOP_LOGIN = {
  COPY: 'desktop:login-copy',
  OPEN: 'desktop:login-open',
  ACTION: 'desktop:login-action',
  STATE: 'desktop:login-state',
  READ: 'desktop:login-read',
  RETRY_WORKSPACE: 'desktop:retry-workspace',
  LOGOUT_MS: 70000,
  REFRESH_RETRY_MS: 10000,
  HELP: 'Recover funds and close channels',
  DIAGNOSTICS: {
    component: 'desktop-login',
    operation: 'sign-in',
    code: 'DESKTOP_LOGIN_FAILED',
    phases: {
      WORKER: 'worker',
      BROWSER: 'browser',
      SESSION: 'session',
      LOGOUT: 'logout',
    },
  },
} as const;
