// Routes, bounds and deadlines of the OpenAI-compatible chat completions client, and the private warmup
// a server on the seller's own machine runs before its offer is advertised.
import { TIMEOUTS } from '@gyblos/config/limits';
import {
  ENGINE_DONE_REASONS,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';

// Relative to the offer's base URL, which ends in the API version (for example https://host/v1).
export const OPENAI_ROUTES = {
  chat: 'chat/completions',
  models: 'models',
} as const;

export const OPENAI_PARALLEL_SOURCES = [
  { route: '../props', field: 'total_slots' },
  { route: '../server_info', field: 'max_running_requests' },
] as const;

export const OPENAI_LIMITS = {
  // One streamed event and the whole stream, the visible output, a model listing and an error body read
  // for its code.
  stream: { eventCharacters: 64 * 1024, streamCharacters: 2 * 1024 * 1024 },
  outputCharacters: 256 * 1024,
  modelsBytes: 8 * 1024 * 1024,
  errorBytes: 16 * 1024,
  parallelBytes: 1024 * 1024,
} as const;

export const OPENAI_TIMEOUTS = {
  generationMs: TIMEOUTS.generation,
  // A hosted model listing can be large and slower than a local engine's.
  describeMs: 15_000,
  parallelMs: 2000,
} as const;

// The error code OpenAI and compatible providers return with 429 when the account has no credit.
export const OPENAI_QUOTA_CODE = 'insufficient_quota';
export const OPENAI_PROMPT_KEY = /^[0-9a-f]{64}$/;
export const OPENAI_HOST = 'api.openai.com';
// Finish reasons by server: OpenAI and most servers, TGI and Together (eos), Mistral (model_length).
export const OPENAI_FINISH_REASONS = {
  stop: ENGINE_DONE_REASONS.STOP,
  eos: ENGINE_DONE_REASONS.STOP,
  eos_token: ENGINE_DONE_REASONS.STOP,
  length: ENGINE_DONE_REASONS.LENGTH,
  model_length: ENGINE_DONE_REASONS.LENGTH,
} as const;
export const OPENAI_RUNNING_COUNTS_OWNER = 'vllm';
export const OPENAI_STREAM_END = '[DONE]';
export const OPENAI_CONTENT_PARTS = {
  TEXT: 'text',
  THINKING: 'thinking',
} as const;
export const OPENAI_THINKING_SWITCHES = {
  ENABLE_THINKING: 'enable_thinking',
  CHAT_TEMPLATE: 'chat_template',
} as const;
export type OpenAiThinkingSwitch =
  (typeof OPENAI_THINKING_SWITCHES)[keyof typeof OPENAI_THINKING_SWITCHES];
export const OPENAI_THINKING_SHARES = {
  [REASONING_LEVELS.LOW]: 1 / 4,
  [REASONING_LEVELS.MEDIUM]: 1 / 2,
  [REASONING_LEVELS.HIGH]: 3 / 4,
} as const;
export const OPENAI_NO_REASONING_EFFORT = 'none';

export const OPENAI_LOCAL_READINESS = {
  prompt: 'Reply OK.',
  maxTokens: 1,
  // A local server keeps a loaded model resident longer than an offer lives.
  residencyMs: 5 * 60_000,
} as const;
