// Bounds and fixed IPC names for the desktop's local-buyer spending permission.
import { FREE_STREAM } from '@gyblos/protocol/constants';
import {
  DIAGNOSTIC_LEVELS,
  type DiagnosticLevel,
} from '@gyblos/runtime/constants';

export const DESKTOP_X402 = {
  VERSION: 1,
  LEGACY_BUYER_POLICY_VERSION: 1,
  CHANNEL: 'desktop:x402',
  PROGRESS_CHANNEL: 'desktop:x402-progress',
  PAYER_CHANNEL: 'desktop:x402-payer',
  MAX_BYTES: 1048576,
  MAX_RECORDS: 1000,
  MAX_ID: 128,
  MAX_PROMPT: 16384,
  MAX_RESPONSE: 262144,
  REQUEST_MS: 180000,
  STATUS_MS: 10000,
  STOPPED_MS: 5000,
  EXPLORER: 'https://explorer.solana.com/tx/',
  ATOMIC_DECIMALS: 6,
  AMOUNT_SCALE: 1000000,
  SIGNATURE_PREFIX: 8,
  SIGNATURE_SUFFIX: 6,
  MIN_TOKEN_LENGTH: 16,
  MAX_TOKEN_LENGTH: 512,
  START_MS: 60000,
  START_WAITS_MS: [1000, 2000, 4000, 8000],
  START_POLL_MS: 200,
  SETTINGS_BYTES: 1024,
  STOP_MS: 15000,
  MAX_RELAY_TOKEN: 8192,
  MAX_RELAYS_LENGTH: 8192,
  MAX_COLLECTOR_URL_LENGTH: 8192,
  MAX_TRANSPORT_ADDRESS: 2048,
  SERVICE_FILE: 'buyer-service.cjs',
} as const;
// SSE repeats an envelope per delta and JSON can escape one character into six bytes.
// These framing budgets do not enlarge the existing decoded answer or execution limits.
export const DESKTOP_X402_STREAM = {
  maxEvents: FREE_STREAM.maxEvents + 2,
  frameBytes: DESKTOP_X402.MAX_RESPONSE * 6 + 1024,
  wireBytes: DESKTOP_X402.MAX_RESPONSE * 6 + (FREE_STREAM.maxEvents + 2) * 1024,
} as const;
export const X402_ACTION = {
  STATUS: 'status',
  REVIEW: 'review-payment',
  CONNECT: 'connect',
  AUTHORIZE: 'authorize',
  SEND: 'send',
  STOP: 'stop',
  FINISH: 'finish',
  EXPLORER: 'explorer',
  CONFIGURE_WHEN_EXHAUSTED: 'configure-when-exhausted',
  CONFIGURE_CHANNELS: 'configure-channels',
  CONFIGURE_PAID: 'configure-paid',
  START_BUYER: 'start-buyer',
  COPY_PAYER: 'copy-payer',
  COPY_MINT: 'copy-mint',
} as const;

export const PAYER_REBIND = {
  CHANGED: 'changed',
  DEFERRED: 'deferred',
  REFUSED: 'refused',
} as const;
export type PayerRebind = (typeof PAYER_REBIND)[keyof typeof PAYER_REBIND];

export function buyerStartupAction(action: unknown) {
  return (
    action === X402_ACTION.CONNECT ||
    action === X402_ACTION.START_BUYER ||
    action === X402_ACTION.STATUS ||
    action === X402_ACTION.CONFIGURE_PAID ||
    action === X402_ACTION.CONFIGURE_WHEN_EXHAUSTED ||
    action === X402_ACTION.CONFIGURE_CHANNELS
  );
}

export const USDC_API = {
  CHANNEL: 'desktop:usdc-api-keys',
  POLL_MS: 3000,
  DEFAULT_LIMIT: '1',
  KEY_MASK: '••••',
  CREATE_COPY_MS: 10 * 60 * 1000,
} as const;
export const USDC_AGENT_SETUP = {
  maxPathCharacters: 4096,
  claudeCommand: 'claude --settings',
} as const;
export const USDC_AGENT_ERRORS = {
  KEY_MISSING:
    'The private key file for this key is missing or cannot be read, so it cannot be connected. Create a new key, then press Connect.',
  KEY_FILE:
    'The private key file could not be saved. Keep Gyblos open and press Connect to try again.',
  KEY_UNSAVED:
    'A key you created could not be saved to its private key file. Keep Gyblos open and press Connect to save it; if you restart first, Gyblos may be unable to connect that key, so create a new key.',
  FILE: 'The settings file could not be updated because it is not valid. Fix or move the file, then press Connect again.',
} as const;
export const USDC_API_ACTION = {
  STATUS: 'status',
  CREATE: 'create',
  REVOKE: 'revoke',
  COPY_KEY: 'copy-key',
  COPY_URL: 'copy-url',
  COPY_EXAMPLE: 'copy-example',
  FINISH_CREATE: 'finish-create',
  WRITE_AGENT: 'write-agent',
  CHECK_PAYMENTS: 'check-payments',
} as const;
export type UsdcApiAction =
  (typeof USDC_API_ACTION)[keyof typeof USDC_API_ACTION];
export const USDC_API_DIAGNOSTICS = {
  component: 'desktop-usdc-api',
  operation: 'agent-key-file',
} as const;
export const USDC_API_DIAGNOSTIC_PHASES = {
  STORE: 'store',
  REMOVE: 'remove',
} as const;
export const USDC_API_DIAGNOSTIC_CODES = {
  KEY_FILE_STORE_FAILED: 'USDC_API_KEY_FILE_STORE_FAILED',
  KEY_FILE_REMOVE_FAILED: 'USDC_API_KEY_FILE_REMOVE_FAILED',
} as const;
export type UsdcApiDiagnosticPhase =
  (typeof USDC_API_DIAGNOSTIC_PHASES)[keyof typeof USDC_API_DIAGNOSTIC_PHASES];
export type UsdcApiDiagnosticCode =
  (typeof USDC_API_DIAGNOSTIC_CODES)[keyof typeof USDC_API_DIAGNOSTIC_CODES];
export const USDC_API_DIAGNOSTIC_CODE_LEVELS: Record<
  UsdcApiDiagnosticCode,
  DiagnosticLevel
> = {
  [USDC_API_DIAGNOSTIC_CODES.KEY_FILE_STORE_FAILED]: DIAGNOSTIC_LEVELS.WARN,
  [USDC_API_DIAGNOSTIC_CODES.KEY_FILE_REMOVE_FAILED]: DIAGNOSTIC_LEVELS.ERROR,
};
