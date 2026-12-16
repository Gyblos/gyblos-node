// Guided buyer setup owns its new input bounds; selection file bounds are shared with the runtime.
export const BUYER_SELECTION_FILE = { maxBytes: 65_536 } as const;
export const BUYER_CONFIG_TOML_CODES = {
  INVALID: 'INVALID_BUYER_CONFIG_TOML',
  CHANNEL_ID_RETIRED: 'BUYER_CONFIG_CHANNEL_ID_RETIRED',
  TOTAL_DEPOSIT_RETIRED: 'BUYER_CONFIG_TOTAL_DEPOSIT_RETIRED',
} as const;
export const BUYER_CONFIG_LIMITS = {
  confirmedListings: 256,
} as const;
export const RETIRED_CHANNEL_KEYS = {
  CHANNEL_ID: 'channel_id',
  TOTAL_DEPOSIT: 'total_deposit_usdc',
} as const;
export type RetiredChannelKey =
  (typeof RETIRED_CHANNEL_KEYS)[keyof typeof RETIRED_CHANNEL_KEYS];
export const BUYER_CONFIG_VERSION = 1;
export const CHANNEL_WHEN_EXHAUSTED = {
  CONTINUE: 'continue',
  ASK: 'ask',
  STOP: 'stop',
} as const;
export type ChannelWhenExhausted =
  (typeof CHANNEL_WHEN_EXHAUSTED)[keyof typeof CHANNEL_WHEN_EXHAUSTED];
export const BUYER_INIT_CODES = {
  INVALID: 'BUYER_INIT_INVALID',
  EXISTS: 'BUYER_INIT_EXISTS',
  UNAVAILABLE: 'BUYER_INIT_UNAVAILABLE',
  NETWORK: 'BUYER_INIT_NETWORK_MISMATCH',
  NETWORK_CHANGE: 'BUYER_INIT_NETWORK_CHANGE',
} as const;
export const BUYER_INIT_LIMITS = { inputCharacters: 2048 } as const;
export const BUYER_INIT_FIELDS = {
  SELLER_NODE_ID: 'sellerNodeId',
  SELLER_OWNER: 'sellerOwner',
  MODEL_ID: 'modelId',
  VARIANT: 'variant',
  QUANTIZATION: 'quantization',
  MAX_TOKENS: 'maxTokens',
  MAX_USDC: 'maxUsdc',
  INPUT_PRICE: 'inputUsdcPerMtok',
  OUTPUT_PRICE: 'outputUsdcPerMtok',
  DISCOVERY_URL: 'discoveryUrl',
  RELAY_URL: 'relayUrl',
  RPC_URL: 'rpcUrl',
} as const;
export type BuyerInitField =
  (typeof BUYER_INIT_FIELDS)[keyof typeof BUYER_INIT_FIELDS];

export const BUYER_INIT_MODES = {
  SHORT: 'short',
  ADVANCED: 'advanced',
} as const;
export type BuyerInitMode =
  (typeof BUYER_INIT_MODES)[keyof typeof BUYER_INIT_MODES];
