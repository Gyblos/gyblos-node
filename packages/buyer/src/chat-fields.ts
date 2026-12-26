import { isDeepStrictEqual } from 'node:util';

import { effortNames } from './chat-constants';

export const CHAT_FORMATS = {
  CHAT: 'chat',
  MESSAGES: 'messages',
  RESPONSES: 'responses',
} as const;
export type ChatFormat = (typeof CHAT_FORMATS)[keyof typeof CHAT_FORMATS];

export const FIELD_USES = {
  HONORED: 'honored',
  NO_EFFECT: 'no-effect',
  PREFERRED: 'preferred',
  REQUIRED: 'required',
  NOT_APPLIED: 'not-applied',
  REFUSED: 'refused',
} as const;
export interface FieldRule {
  readonly use: (typeof FIELD_USES)[keyof typeof FIELD_USES];
  readonly accepts?: readonly unknown[];
  readonly neutral?: number | boolean;
  readonly closed?: true;
}
type FieldRow = Partial<Readonly<Record<ChatFormat, FieldRule>>>;

const honored: FieldRule = { use: FIELD_USES.HONORED };
const closed: FieldRule = { ...honored, closed: true };
const noEffect: FieldRule = { use: FIELD_USES.NO_EFFECT };
const notApplied: FieldRule = { use: FIELD_USES.NOT_APPLIED };
const preferred: FieldRule = { use: FIELD_USES.PREFERRED };
const penalty: FieldRule = { ...preferred, neutral: 0 };
const required: FieldRule = { use: FIELD_USES.REQUIRED, neutral: 1 };
const oneCall = (neutral: boolean): FieldRule => ({
  use: FIELD_USES.REQUIRED,
  neutral,
  accepts: [true, false],
});
const refused = (...accepts: unknown[]): FieldRule => ({
  use: FIELD_USES.REFUSED,
  accepts,
});
const every = (rule: FieldRule): FieldRow => ({
  chat: rule,
  messages: rule,
  responses: rule,
});
const json: FieldRule = { use: FIELD_USES.REQUIRED };
const openAi = (rule: FieldRule): FieldRow => ({ chat: rule, responses: rule });

export const REQUEST_FIELDS: Readonly<Record<string, FieldRow>> = {
  model: every(honored),
  models: every(honored),
  messages: { chat: honored, messages: honored },
  system: { messages: honored },
  input: { responses: honored },
  instructions: { responses: honored },
  max_tokens: { chat: honored, messages: honored },
  max_completion_tokens: { chat: honored },
  max_output_tokens: { responses: honored },
  stream: every(honored),
  stop: { chat: honored },
  stop_sequences: { messages: honored },
  tools: every(honored),
  tool_choice: every(honored),
  parallel_tool_calls: openAi(oneCall(true)),
  'tool_choice.disable_parallel_tool_use': { messages: oneCall(false) },
  reasoning_effort: { chat: honored },
  reasoning: { chat: honored, responses: closed },
  'reasoning.effort': {
    chat: honored,
    responses: { ...honored, accepts: effortNames },
  },
  'reasoning.summary': { chat: notApplied, responses: refused('auto') },
  thinking: { messages: honored },
  output_config: { messages: closed },
  'output_config.effort': { messages: honored },
  'output_config.format': { messages: json },
  output_format: { messages: json },
  response_format: { chat: json },
  text: { responses: closed },
  'text.format': { responses: json },
  'text.verbosity': { responses: notApplied },
  verbosity: { chat: notApplied },
  temperature: { chat: preferred, messages: preferred, responses: required },
  top_p: { chat: preferred, messages: preferred, responses: required },
  top_k: { chat: notApplied, messages: notApplied },
  min_p: { chat: notApplied },
  top_a: { chat: notApplied },
  presence_penalty: { chat: penalty },
  frequency_penalty: { chat: penalty },
  repetition_penalty: { chat: notApplied },
  seed: { chat: preferred },
  logit_bias: { chat: refused({}) },
  logprobs: { chat: refused(false) },
  top_logprobs: openAi(refused()),
  n: { chat: refused(1) },
  modalities: { chat: refused(['text']) },
  audio: { chat: refused() },
  functions: { chat: refused([]) },
  function_call: { chat: refused('none') },
  max_tool_calls: { responses: refused() },
  plugins: { chat: refused([]) },
  web_search_options: { chat: refused() },
  mcp_servers: { messages: refused([]) },
  container: { messages: refused() },
  store: { chat: noEffect, responses: refused(false) },
  background: { responses: refused(false) },
  previous_response_id: { responses: refused() },
  conversation: { responses: refused() },
  prompt: { responses: refused() },
  truncation: { responses: refused('disabled') },
  context_management: { messages: notApplied, responses: refused() },
  cache_control: { chat: noEffect, messages: noEffect },
  prompt_cache_key: openAi(noEffect),
  prompt_cache_options: openAi(noEffect),
  prompt_cache_retention: openAi(noEffect),
  safety_identifier: openAi(noEffect),
  user: openAi(noEffect),
  metadata: every(noEffect),
  client_metadata: { responses: noEffect },
  service_tier: every(noEffect),
  stream_options: openAi(noEffect),
  include: { responses: notApplied },
  prediction: { chat: noEffect },
  provider: { chat: notApplied },
  route: { chat: notApplied },
  transforms: { chat: notApplied },
  usage: { chat: noEffect },
  debug: { chat: noEffect },
};

const RULES = new Map(Object.entries(REQUEST_FIELDS));

export function refusedField(
  name: string,
  value: unknown,
  format: ChatFormat,
  open = false,
): string | undefined {
  const rule = RULES.get(name)?.[format];
  if (!rule) return open && !RULES.has(name) ? undefined : name;
  if (value === null || value === undefined) return undefined;
  if (
    rule.accepts &&
    !rule.accepts.some((accepted) => isDeepStrictEqual(accepted, value))
  )
    return name;
  if (typeof value !== 'object' || Array.isArray(value))
    return rule.closed ? name : undefined;
  for (const [key, inner] of Object.entries(value)) {
    const found = refusedField(`${name}.${key}`, inner, format, !rule.closed);
    if (found !== undefined) return found;
  }
  return undefined;
}
