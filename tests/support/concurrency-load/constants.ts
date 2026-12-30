import { ROUTES } from '@gyblos/config';
import { ENGINE_KINDS, OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';

export const LOAD_ENGINES = {
  OPENAI: ENGINE_KINDS.OPENAI,
  OLLAMA: ENGINE_KINDS.OLLAMA,
  PACED: 'paced',
} as const;
export type LoadEngine = (typeof LOAD_ENGINES)[keyof typeof LOAD_ENGINES];

export const LOAD_PAYMENTS = {
  FREE: OFFER_PRICING_KINDS.FREE,
  PAID: OFFER_PRICING_KINDS.PAID,
  MIXED: 'mixed',
} as const;
export type LoadPayment = (typeof LOAD_PAYMENTS)[keyof typeof LOAD_PAYMENTS];

export const LOAD = {
  rigMs: 4 * 60 * 60 * 1000,
  requestMs: 170_000,
  sampleMs: 500,
  maxServiceSamples: 10_000,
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
  tag: /\[load-b(\d+)-r\d+\]/,
  freeCap: 10_000_000,
  buyerCap: 1_000_000,
  pacedModel: 'paced/model',
  generationPaths: [ROUTES.inference, ROUTES.ollamaGenerate],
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
