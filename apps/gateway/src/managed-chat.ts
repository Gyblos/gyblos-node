import { z } from 'zod';

import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import { TOOL_CHOICES, TOOL_LIMITS, TOOL_ROLE } from '@gyblos/protocol/tools';

import { MANAGED_POLICY } from './constants';
import { invalid, safeChat, type Chat } from './contract';

const name = z.string().min(1).max(TOOL_LIMITS.nameCharacters);
const object = z.record(z.string(), z.unknown());
const call = z.object({
  id: z.string().min(1),
  type: z.literal('function'),
  function: z.object({ name, arguments: z.string() }),
});
const message = z
  .strictObject({
    role: z.union([
      z.enum(FREE_CHAT_ROLES),
      z.literal(TOOL_ROLE),
      z.literal('developer'),
    ]),
    name: z.string().optional(),
    content: z.string().nullish(),
    reasoning: z.string().nullish(),
    reasoning_content: z.string().nullish(),
    tool_calls: z.array(call).min(1).max(TOOL_LIMITS.maxCallsPerTurn).nullish(),
    tool_call_id: z.string().min(1).optional(),
  })
  .refine(
    (row) =>
      (row.role === TOOL_ROLE) === (row.tool_call_id !== undefined) &&
      (!row.tool_calls || row.role === FREE_CHAT_ROLES.ASSISTANT) &&
      (typeof row.content === 'string' || !!row.tool_calls),
  );
const tool = z.object({
  type: z.literal('function'),
  function: z.object({
    name,
    description: z.string().nullish(),
    parameters: object.optional(),
    strict: z.boolean().nullish(),
  }),
});
const choice = z.union([
  z.enum(TOOL_CHOICES),
  z.object({ type: z.literal('function'), function: z.object({ name }) }),
]);
const format = z.union([
  z.object({ type: z.enum(['text', 'json_object']) }),
  z.object({
    type: z.literal('json_schema'),
    json_schema: z.object({
      name,
      schema: object,
      strict: z.boolean().nullish(),
    }),
  }),
]);
const penalty = z
  .number()
  .min(-MANAGED_POLICY.maxPenalty)
  .max(MANAGED_POLICY.maxPenalty)
  .nullish();
const options = z.object({
  messages: z.array(message).min(1),
  temperature: z.number().min(0).max(2).nullish(),
  top_p: z.number().min(0).max(1).nullish(),
  frequency_penalty: penalty,
  presence_penalty: penalty,
  reasoning_effort: z.string().min(1).nullish(),
  seed: z.int().nullish(),
  stop: z.union([z.string(), z.array(z.string()).min(1)]).nullish(),
  response_format: format.nullish(),
  tools: z.array(tool).max(TOOL_LIMITS.maxTools).nullish(),
  tool_choice: choice.nullish(),
  parallel_tool_calls: z.boolean().nullish(),
});

export function validateManagedChat(chat: Chat) {
  const result = options.safeParse(chat);
  if (!result.success || (chat.stream_options !== undefined && !chat.stream))
    return invalid();
  const { tools, tool_choice: selected } = result.data;
  if (selected === TOOL_CHOICES.REQUIRED && !tools?.length) return invalid();
  if (
    selected &&
    typeof selected === 'object' &&
    !tools?.some((entry) => entry.function.name === selected.function.name)
  )
    return invalid();
  return chat;
}
export function fitsMerchantInput(chat: Chat, maxInputTokens: number) {
  const {
    model: _model,
    max_tokens: _tokens,
    max_completion_tokens: _completion,
    stream: _stream,
    stream_options: _options,
    ...input
  } = chat;
  return (
    new TextEncoder().encode(JSON.stringify(input)).byteLength <= maxInputTokens
  );
}

export function managedChat(input: unknown) {
  return validateManagedChat(safeChat(input));
}
