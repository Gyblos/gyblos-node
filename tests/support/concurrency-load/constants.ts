export const LOAD_ENGINES = {
  OPENAI: 'openai',
  OLLAMA: 'ollama',
  PACED: 'paced',
} as const;
export type LoadEngine = (typeof LOAD_ENGINES)[keyof typeof LOAD_ENGINES];

export const LOAD_PAYMENTS = {
  FREE: 'free',
  PAID: 'paid',
  MIXED: 'mixed',
} as const;
export type LoadPayment = (typeof LOAD_PAYMENTS)[keyof typeof LOAD_PAYMENTS];

export const LOAD = {
  requestMs: 170_000,
  sampleMs: 500,
  warmupTries: 12,
  warmupRetryMs: 3_000,
  loginRenewMs: 120_000,
  chainTickMs: 1_000,
  slotsPerTick: 2n,
  globalPerConnections: 8,
  recoveryTries: 20,
  recoveryRetryMs: 3_000,
  settleMs: 2_000,
  receiptTries: 10,
  tag: /\[load-b\d+-r\d+\]/,
  freeCap: 10_000_000,
  buyerCap: 1_000_000,
  pacedModel: 'paced/model',
  generationPaths: ['/v1/chat/completions', '/api/generate'],
} as const;

export const LOAD_DEFAULTS = {
  engine: LOAD_ENGINES.PACED,
  payment: LOAD_PAYMENTS.FREE,
  buyers: 2,
  rounds: 2,
  maxTokens: 64,
  promptWords: 0,
  contextTokens: 4096,
  pacedMs: 50,
} as const;
