import {
  ENGINE_ERROR_CODES,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';
import {
  hasToolTurns,
  isToolConversation,
  TOOL_CHOICES,
  TOOL_ROLE,
  type ToolCall,
  type ToolChatMessage,
  type ToolChoice,
  type ToolDefinition,
} from '@gyblos/protocol/tools';

import { MODEL_LIMITS } from './constants';
import { pythonTrim } from './python-trim';
import { qwenFunction, qwenToolDefinition } from './qwen-function';
import { TokenizerError } from './tokenizer-error';

export interface Qwen4TemplateSegment {
  text: string;
  controlToken: boolean;
}

const REASONING_OFF_INSTRUCTION = 'Reasoning effort is set to off.';
const TOOLS_HEADER = `# Tools

You may call one or more functions to assist with the user query.

You are provided with function signatures within <tools></tools> XML tags:
<tools>
`;
const TOOLS_FOOTER = `</tools>

If you choose to call a function, use exactly this format:
`;
const TOOLS_EXAMPLE = `<function={function-name}>
<parameter={parameter-name}>
{parameter-value}
</parameter>
</function>
`;

const control = (text: string) => ({ text, controlToken: true });
const data = (text: string) => ({ text, controlToken: false });
const END = [control('<|im_end|>'), data('\n')];
const EMPTY_THOUGHT = [control('<think>'), control('</think>')];

const roleStart = (role: ToolChatMessage['role']) => [
  control('<|im_start|>'),
  data(`${role}\n`),
];

const toolCall = (body: string) => [
  control('<tool_call>'),
  data('\n'),
  data(body),
  control('</tool_call>'),
];

function unsupported() {
  return new TokenizerError(
    ENGINE_ERROR_CODES.REJECTED,
    'Unsupported conversation for the chat template.',
  );
}

function toolsBlock(tools: readonly ToolDefinition[]) {
  return [
    data('\n\n'),
    data(TOOLS_HEADER),
    ...tools.flatMap((tool) => [data(qwenToolDefinition(tool)), data('\n')]),
    data(TOOLS_FOOTER),
    ...toolCall(TOOLS_EXAMPLE),
  ];
}

export function renderQwen4Output(
  content: string,
  calls: readonly ToolCall[] = [],
): Qwen4TemplateSegment[] {
  return [
    data(content),
    ...calls.flatMap((call) => toolCall(qwenFunction(call))),
  ];
}

function supported(message: ToolChatMessage) {
  return (
    typeof message.content === 'string' &&
    !('tool_calls' in message) &&
    !('reasoning' in message) &&
    !('reasoning_content' in message)
  );
}

function inCallOrder(messages: readonly ToolChatMessage[]): ToolChatMessage[] {
  const ordered: ToolChatMessage[] = [];
  let results = new Map<string, number>();
  for (const message of messages) {
    if ('toolCallId' in message) {
      ordered[results.get(message.toolCallId)!] = message;
      continue;
    }
    ordered.push(message);
    if ('toolCalls' in message)
      results = new Map(
        message.toolCalls.map(({ id }, index) => [id, ordered.length + index]),
      );
  }
  return ordered;
}

function turn(message: ToolChatMessage): Qwen4TemplateSegment[] {
  if (!supported(message)) throw unsupported();
  switch (message.role) {
    case FREE_CHAT_ROLES.SYSTEM:
    case FREE_CHAT_ROLES.USER:
      return [data(message.content)];
    case TOOL_ROLE:
      return [data(message.content), data('\n')];
    case FREE_CHAT_ROLES.ASSISTANT:
      return [
        ...EMPTY_THOUGHT,
        ...renderQwen4Output(
          pythonTrim(message.content),
          'toolCalls' in message ? message.toolCalls : [],
        ),
      ];
    default:
      throw unsupported();
  }
}

export function renderQwen4Conversation(
  messages: readonly ToolChatMessage[],
  tools?: readonly ToolDefinition[],
  choice?: ToolChoice,
): Qwen4TemplateSegment[] {
  const toolTurns =
    hasToolTurns(messages) || messages.some(({ role }) => role === TOOL_ROLE);
  if (toolTurns && !isToolConversation(messages)) throw unsupported();
  const offered = choice === TOOL_CHOICES.NONE ? undefined : tools;
  const segments = [
    ...roleStart(FREE_CHAT_ROLES.SYSTEM),
    data(REASONING_OFF_INSTRUCTION),
    ...(offered?.length ? toolsBlock(offered) : []),
    ...END,
    ...inCallOrder(messages).flatMap((message) => [
      ...roleStart(message.role),
      ...turn(message),
      ...END,
    ]),
    ...roleStart(FREE_CHAT_ROLES.ASSISTANT),
    ...EMPTY_THOUGHT,
  ].filter(({ text }) => text);

  const characters = segments.reduce(
    (total, segment) => total + segment.text.length,
    0,
  );
  if (characters > MODEL_LIMITS.maxConversationCharacters) throw unsupported();
  return segments;
}
