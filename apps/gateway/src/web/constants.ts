import { CREDIT_EVENT, METHODS, PROVIDERS } from '../constants';

export const PAGES = {
  overview: 'Overview',
  playground: 'Playground',
  keys: 'API keys',
  providers: 'Providers',
  activity: 'Activity',
  credits: 'Credits',
} as const;
export type Page = keyof typeof PAGES;
export const BRAND = {
  docs: 'https://docs.gyblos.com',
  source: 'https://github.com/Gyblos/gyblos-node',
  logo: '/gyblos-wordmark-solid-light.svg',
} as const;
export const BRAND_NAMES = {
  [PROVIDERS.GYBLOS]: 'Gyblos',
  [PROVIDERS.MANAGED]: 'Gyblos credits',
  [PROVIDERS.OPENAI]: 'OpenAI',
  [PROVIDERS.OPENROUTER]: 'OpenRouter',
  [PROVIDERS.ANTHROPIC]: 'Anthropic',
} as const;
export const EXAMPLE_NAMES = {
  [PROVIDERS.OPENAI]: 'gpt-4o-mini',
  [PROVIDERS.OPENROUTER]: 'openai/gpt-4o-mini',
  [PROVIDERS.ANTHROPIC]: 'claude-sonnet-4-5',
} as const;
export const PAYMENT_NAMES = {
  [METHODS.CARD]: 'Card',
  [METHODS.USDC]: 'USDC on Solana',
} as const;
export const MOVEMENTS = {
  [CREDIT_EVENT.TOPUP]: 'Top-up',
  [CREDIT_EVENT.HOLD]: 'Reservation',
  [CREDIT_EVENT.CAPTURE]: 'Inference charge',
  [CREDIT_EVENT.RELEASE]: 'Reservation released',
} as const;
export const LANGUAGES = {
  SHELL: 'cURL',
  TYPESCRIPT: 'TypeScript',
  PYTHON: 'Python',
} as const;
export type Language = (typeof LANGUAGES)[keyof typeof LANGUAGES];
export const TABLE_SIZES = [5, 10, 25, 50] as const;
export const UI = {
  copyTimeout: 2000,
  refreshEvery: 60000,
  signInTimeout: 40000,
  week: 7,
  pct: 100,
  micros: 1000000,
  chatText: 24000,
  responseLimit: 1024,
  paymentQrSize: 224,
  paymentQrMargin: 4,
  small: 14,
  normal: 18,
  large: 24,
  stroke: 1.7,
  decimals: 2,
  short: 3,
  spark: 5,
  ringCount: 58,
  ringSteps: 156,
  field: 1200,
  bend: 0.58,
  tilt: 0.39,
  dim: 0.65,
  fade: 0.25,
  alpha: 0.45,
  scale: 0.8,
  depth: 0.18,
  theta: 0.08,
} as const;
