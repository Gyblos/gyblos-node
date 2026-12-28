import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import {
  FREE_CHAT_ROLES,
  FREE_EXECUTION,
  REASONING_LEVELS,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';
import { TOOL_LIMITS } from '@gyblos/protocol/tools';

export const FREE_CHAT_FIELDS = {
  MODEL: 'model',
  MESSAGES: 'messages',
  MAX_TOKENS: 'max_tokens',
  MAX_COMPLETION_TOKENS: 'max_completion_tokens',
  STREAM: 'stream',
} as const;
// An unsupported field is named back only when it looks like a plain field name.
export const FREE_CHAT_FIELD_NAME = /^[A-Za-z0-9_]{1,64}$/;

export const BUDGET_LEVELS = {
  lowTokens: 1024,
  mediumTokens: 2048,
} as const;
const EFFORT_LEVELS: ReadonlyMap<unknown, ReasoningLevel> = new Map([
  ...Object.values(REASONING_LEVELS).map((level) => [level, level] as const),
  ['none', REASONING_LEVELS.OFF],
  ['minimal', REASONING_LEVELS.LOW],
  ['xhigh', REASONING_LEVELS.HIGH],
  ['max', REASONING_LEVELS.HIGH],
]);
export const effortLevel = (effort: unknown) => EFFORT_LEVELS.get(effort);
export const effortNames = [...EFFORT_LEVELS.keys()];

type ChatRole = (typeof FREE_CHAT_ROLES)[keyof typeof FREE_CHAT_ROLES];
// `developer` is the newer name for system instructions.
const OPENAI_ROLES: Readonly<Record<string, ChatRole>> = {
  system: FREE_CHAT_ROLES.SYSTEM,
  developer: FREE_CHAT_ROLES.SYSTEM,
  user: FREE_CHAT_ROLES.USER,
  assistant: FREE_CHAT_ROLES.ASSISTANT,
};

export const OPENROUTER = {
  // The request's own fallback list of model names; the first one this endpoint serves answers.
  fallbackField: 'models',
  maxFallbacks: 8,
  // Name suffixes that only choose among OpenRouter's providers (free tier, fastest, cheapest), so they name
  // the same model here. Suffixes that change the answer, such as :online (web search), do not.
  routingSuffixes: [':free', ':nitro', ':floor'],
} as const;
export const MODEL_LOOKUP = { maxReads: 8 } as const;

// Stop sequences the buyer honors on the answer it shows: at most this many, each this long at most.
export const CHAT_STOP = {
  maxSequences: 4,
  maxBytes: 256,
} as const;

export const OPENAI_CHAT = {
  roles: OPENAI_ROLES,
  messageFields: [
    'role',
    'content',
    'name',
    'refusal',
    'tool_calls',
    'tool_call_id',
    'cache_control',
    'reasoning',
    'reasoning_content',
    'reasoning_details',
  ] as readonly string[],
  partFields: ['type', 'text', 'cache_control'] as readonly string[],
} as const;

export const ANTHROPIC_CHAT = {
  messageFields: ['role', 'content'] as readonly string[],
  // Prompt-caching marks and citations do not change the text asked.
  partFields: [
    'type',
    'text',
    'cache_control',
    'citations',
  ] as readonly string[],
} as const;

// OpenAI's Responses API, which Codex CLI speaks: a stateless subset. Bookkeeping and hints Codex sends are
// accepted and ignored; anything that would store state, change the output's shape or call tools a provider
// runs is refused, never silently dropped.
export const RESPONSES_CHAT = {
  // Input items: messages, function calls and their outputs. Message ids, status and phase are bookkeeping.
  messageFields: [
    'type',
    'role',
    'content',
    'id',
    'status',
    'phase',
  ] as readonly string[],
  // `namespace`: Codex CLI 0.162 names the tool group a call came from (its sub-agent or MCP tools, offered
  // on another provider); the call is kept as history and the group is ignored, as tool groups are.
  callFields: [
    'type',
    'id',
    'status',
    'name',
    'arguments',
    'call_id',
    'namespace',
  ] as readonly string[],
  outputFields: [
    'type',
    'id',
    'call_id',
    'name',
    'output',
  ] as readonly string[],
  textParts: ['input_text', 'output_text'] as readonly string[],
  imagePlaceholder: '[image omitted: this model reads text only]',
  trimmedPlaceholder: '[conversation continues]',
  // History items that record work no seller does: the model's reasoning and a provider's own search.
  skippedItems: ['reasoning', 'web_search_call'] as readonly string[],
  // Provider-run search Codex offers on every request, and the tool groups (namespaces) Codex CLI 0.162+
  // sends for its own sub-agents and MCP servers: no seller runs them, so the model is not offered them.
  skippedTools: [
    'web_search',
    'web_search_preview',
    'namespace',
  ] as readonly string[],
  mcpGroupPrefix: 'mcp__',
  mcpNotice:
    'Codex sent MCP server tools; sellers cannot run them, so they are not offered to the model. Turn MCP servers off for Gyblos sessions.',
  partFields: ['type', 'text', 'annotations', 'logprobs'] as readonly string[],
  toolFields: [
    'type',
    'name',
    'description',
    'parameters',
    'strict',
  ] as readonly string[],
} as const;

// Codes Codex CLI acts on: a full context makes it compact, and invalid_prompt stops without retrying.
export const RESPONSES_CODES = {
  contextFull: BUYER_API.CONTEXT_LENGTH_EXCEEDED,
  stopped: 'invalid_prompt',
  stoppedMessage: (code: string, reason?: string) =>
    `${reason ?? `The request may have been sent (${code}).`} It will not be retried automatically.`,
  field: BUYER_API.ERROR_CODE_FIELD,
} as const;

export const CONTEXT_FULL_ERRORS = {
  openAi: (message: string) =>
    `This request exceeds the model's maximum context length. ${message}`,
  anthropic: (message: string) => `prompt is too long: ${message}`,
} as const;

export const FREE_CHAT_DETAILS = {
  // A seller's engine ran out of time (engine_timeout): before any text, it could not read a prompt this
  // size in time; after text, it could not finish. The failed seller loses weight, so a resend goes elsewhere.
  sellerTooSlowToRead:
    'This seller was too slow to read a request this size and stopped before answering (engine_timeout). Send it again to try another seller, or shorten the conversation.',
  sellerTooSlowToFinish:
    'This seller was too slow to finish the answer and stopped (engine_timeout). Send it again to try another seller, or ask for a shorter answer.',
  coolingDown: (seconds: number) =>
    `no seller is available: every seller failed recently; retry in ${seconds} s`,
  sellerAway:
    'Another seller could not answer this time: ask again in a moment.',
  body: 'the body must be a JSON object with model and messages',
  fields: 'the request has a field this endpoint does not support',
  unsupported: (field: string) =>
    `${field} is not supported yet; remove it or send its default`,
  option: (name: string, minimum: number, maximum: number) =>
    `${name} must be a number from ${minimum} to ${maximum}`,
  noSamplingSeller:
    'no seller you can use right now applies temperature or top_p for this model',
  samplingRefused:
    'this seller does not apply temperature or top_p for this model',
  noOneCallSeller:
    'no seller you can use right now offers one tool call at a time for this model',
  oneCallRefused:
    'this seller does not offer one tool call at a time for this model',
  noJsonSeller:
    'no seller you can use right now offers JSON output for this model',
  jsonRefused: "this seller can't give JSON output for this model right now",
  noJsonToolsSeller:
    'no seller you can use right now offers JSON output together with tools for this model',
  jsonToolsRefused:
    "this seller can't give JSON output together with tools for this model right now",
  wholeOption: (name: string, minimum: number, maximum: number) =>
    `${name} must be a whole number from ${minimum} to ${maximum}`,
  model: (modelId: string) => `model must be ${modelId}`,
  unknownModel: (names: readonly string[]) =>
    `model must be one of: ${names.join(', ')}`,
  noModelOffered:
    'No seller is offering this model right now; try again later or choose another model.',
  maxTokens: 'max_tokens must be a positive integer',
  anthropicMaxTokens: 'max_tokens is required and must be a positive integer',
  bothMaxTokens:
    'max_tokens and max_completion_tokens must match when both are sent',
  stream: 'stream must be true or false',
  noStream: 'stream must be false or absent',
  json: 'the body must be valid UTF-8 JSON',
  tools:
    'tools must be functions, each with a unique name and a JSON Schema object for its input',
  tooManyTools: `at most ${TOOL_LIMITS.maxTools} tools can be offered at once`,
  toolName: (index: number) =>
    `tools[${index}]: a name must be 1 to ${TOOL_LIMITS.nameCharacters} letters, digits, _ or -`,
  duplicateTool: (index: number) =>
    `tools[${index}]: another tool already has this name`,
  toolSchema: (index: number) =>
    `tools[${index}]: the input schema must be a JSON object of at most ${TOOL_LIMITS.jsonBytes} bytes and ${TOOL_LIMITS.jsonLevels} levels`,
  jsonSchema: 'the JSON schema is not valid or is larger than 64 KB',
  jsonSchemaName: `the JSON schema needs a name of 1 to ${TOOL_LIMITS.nameCharacters} letters, digits, _ or -`,
  jsonWord: 'to use json_object, a message must contain the word JSON',
  toolChoice:
    'tool_choice must be auto, none, required (any) or one named tool',
  serverTools:
    'server tools (web search, code execution and others run by a provider) are not supported',
  noToolSeller: 'no seller offers tools for this model right now',
  noFastSeller:
    'no seller can read a request this size in time right now; shorten the conversation or try again later',
  unsupportedTools: 'tools are not served on this endpoint',
  stop: `stop must be a non-empty string or a list of at most ${CHAT_STOP.maxSequences} of them, each at most ${CHAT_STOP.maxBytes} bytes`,
  models: `models must be a list of at most ${OPENROUTER.maxFallbacks} model names`,
  responsesInput:
    'input must be text or a list of message, function_call and function_call_output items with text content',
  responsesItem: (type: string) =>
    `input items of type ${type} are not supported; only message, function_call and function_call_output`,
  responsesTool: (type: string) =>
    `tools of type ${type} are not supported; only function tools`,
} as const;

export const CHAT_MESSAGE_DETAILS = {
  shape:
    'messages must be a non-empty list of system, user and assistant messages with text content',
  order:
    'the conversation must start with a user message, answer every tool call with one result, and end with a user message or results',
  parts: 'only text content is supported; images and other parts are not',
  tools: 'the legacy function role is not supported; use tools',
  toolCalls:
    'tool calls need an id, the name of a tool and a JSON object for arguments, and each result the id of its call',
  count: `the conversation may hold at most ${FREE_EXECUTION.maxMessages} messages`,
  content: `the conversation text must be at most ${BATCH_CHANNEL.inputBytes} bytes`,
} as const;

// Anthropic's error kinds by HTTP status, so its SDKs classify a refusal as they would Anthropic's own.
export const HTTP_ERROR_KINDS: Readonly<Record<string, string>> = {
  400: 'invalid_request_error',
  401: 'authentication_error',
  404: 'not_found_error',
  413: 'request_too_large',
  429: 'rate_limit_error',
  504: 'timeout_error',
  default: 'api_error',
};

// Paths the local endpoint serves besides ROUTES.inference (OpenAI chat completions).
export const CHAT_ROUTES = {
  countTokens: '/v1/messages/count_tokens',
  models: '/v1/models',
  messages: '/v1/messages',
  responses: '/v1/responses',
} as const;
