export const CLI_E2E_MEMORY_COMMANDS: readonly string[] = ['seller', 'doctor'];

export const CLI_E2E_ENV = {
  issuer: 'CLI_E2E_PUBLIC_ISSUER',
  addresses: 'CLI_E2E_ADDRESSES_FILE',
  buyerPort: 'CLI_E2E_BUYER_PORT',
  relayPeers: 'CLI_E2E_RELAY_PEERS_FILE',
  terminal: 'CLI_E2E_TERMINAL',
  stderrTerminal: 'CLI_E2E_STDERR_TERMINAL',
  buyerAuth: 'CLI_E2E_BUYER_AUTH_URL',
  gists: 'CLI_E2E_GISTS_URL',
  tokenizer: 'CLI_E2E_TOKENIZER',
  clock: 'CLI_E2E_CLOCK_FILE',
  expiredCheckMs: 'CLI_E2E_EXPIRED_CHECK_MS',
  pollMs: 'CLI_E2E_POLL_MS',
  channelRequests: 'CLI_E2E_CHANNEL_REQUESTS',
  readinessTickMs: 'CLI_E2E_READINESS_TICK_MS',
  catalogMs: 'CLI_E2E_CATALOG_MS',
  publishTickMs: 'CLI_E2E_PUBLISH_TICK_MS',
  selectionRefreshMs: 'CLI_E2E_SELECTION_REFRESH_MS',
  legacyRoot: 'CLI_E2E_LEGACY_ROOT',
  slowChain: 'CLI_E2E_SLOW_CHAIN',
  desktopChosenPrices: 'CLI_E2E_DESKTOP_CHOSEN_PRICES',
  chainReadMs: 'CLI_E2E_CHAIN_READ_MS',
  sellerMessageMs: 'CLI_E2E_SELLER_MESSAGE_MS',
  readLog: 'CLI_E2E_READ_LOG',
  channelWindow: 'CLI_E2E_CHANNEL_WINDOW',
  loopFile: 'CLI_E2E_LOOP_FILE',
  loopMs: 'CLI_E2E_LOOP_MS',
  controlCuts: 'CLI_E2E_CONTROL_CUTS_FILE',
  refusedMethod: 'CLI_E2E_REFUSED_METHOD_FILE',
  killWrite: 'CLI_E2E_KILL_WRITE_FILE',
  inflatedBill: 'CLI_E2E_INFLATED_BILL',
} as const;

export const CLI_E2E_PRICE_ENDED = 'price ended';
export const CLI_E2E_REPLY_LOST = 'reply lost';
export const CLI_E2E_PART_LOST = 'part lost';

export const CLI_E2E_WRITE_METHODS: readonly string[] = ['sendTransaction'];

const SLOW_CHAIN = process.env[CLI_E2E_ENV.slowChain] === '1';

export const CLI_E2E = {
  slowChain: SLOW_CHAIN,
  externalBlocked: 'cli-e2e: external fetch blocked',
  stepMs: SLOW_CHAIN ? 180_000 : 60_000,
  hostMs: SLOW_CHAIN ? 900_000 : 300_000,
  caseMs: SLOW_CHAIN ? 600_000 : 180_000,
  finalMs: SLOW_CHAIN ? 60_000 : 0,
  readyMs: 60_000,
  pollMs: 50,
  killMs: 10_000,
  outputBytes: 1_048_576,
  buyerTokens: 10_000_000n,
  sellerLamports: 200_000_000n,
  buyerLamports: 50_000_000n,
} as const;

export const CLI_E2E_PORTS = {
  lockDirectory: 'gyblos-cli-e2e-ports',
  floor: 20_000,
  span: 12_000,
  attempts: 200,
} as const;
