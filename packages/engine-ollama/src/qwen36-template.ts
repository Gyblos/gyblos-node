import { ENGINE_ERROR_CODES } from '@gyblos/protocol/constants';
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
import { readPythonJson } from './python-json';
import { TokenizerError } from './tokenizer-error';
import { checkedToolJson } from './tool-json';

function rejected(message: string) {
  return new TokenizerError(ENGINE_ERROR_CODES.REJECTED, message);
}

const TOOLS_HEADER = `# Tools

You have access to the following functions:

<tools>`;
const TOOLS_FOOTER = `
</tools>

If you choose to call a function ONLY reply in the following format with NO suffix:

<tool_call>
<function=example_function_name>
<parameter=example_parameter_1>
value_1
</parameter>
<parameter=example_parameter_2>
This is the value for the second parameter
that can span
multiple lines
</parameter>
</function>
</tool_call>

<IMPORTANT>
Reminder:
- Function calls MUST follow the specified format: an inner <function=...></function> block must be nested within <tool_call></tool_call> XML tags
- Required parameters MUST be specified
- You may provide optional reasoning for your function call in natural language BEFORE the function call, but NOT after
- If there is no function call available, answer the question like normal with your current knowledge and do not tell the user about function calls
</IMPORTANT>`;
const CONTROL =
  /<\|(?:endoftext|(?:im|object_ref|box|quad|vision|audio)_(?:start|end)|(?:vision|image|video|audio|fim)_pad|fim_(?:prefix|middle|suffix)|repo_name|file_sep)\|>|<\/?(?:think|tool_call|tool_response)>|<tts_(?:pad|text_bos|text_eod|text_bos_single)>/;
const PYTHON_WHITESPACE =
  '\\t\\n\\x0B\\x0C\\r\\x1C-\\x1F \\x85\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000';
const PYTHON_SPACE = new RegExp(`[${PYTHON_WHITESPACE}]`, 'u');

function pythonTrim(content: string) {
  let start = 0;
  let end = content.length;
  while (start < end && PYTHON_SPACE.test(content[start]!)) start++;
  while (end > start && PYTHON_SPACE.test(content[end - 1]!)) end--;
  return content.slice(start, end);
}

function checked(content: string) {
  if (CONTROL.test(content))
    throw rejected('Unsupported content for the chat template.');
  return content;
}

const text = (content: string) => checked(pythonTrim(content));

function toolsBlock(tools: readonly ToolDefinition[]): string {
  const lines = tools.map((tool) => {
    if (tool.description !== undefined) checked(tool.description);
    const parameters = checkedToolJson(tool.parameters, checked);
    const definition = JSON.stringify({
      type: 'function',
      function: {
        name: tool.name,
        ...(tool.description !== undefined
          ? { description: tool.description }
          : {}),
        parameters,
      },
    });
    return `\n${readPythonJson(definition).text}`;
  });
  return `${TOOLS_HEADER}${lines.join('')}${TOOLS_FOOTER}`;
}

function invocation(call: ToolCall): string {
  checkedToolJson(call.arguments, checked);
  const { entries } = readPythonJson(call.arguments);
  const parameters = [...(entries ?? [])].map(
    ([key, value]) =>
      `<parameter=${checked(`${key}>`)}\n${value.string ?? value.text}\n</parameter>\n`,
  );
  return `<tool_call>\n<function=${call.name}>\n${parameters.join('')}</function>\n</tool_call>`;
}

export function renderQwen36Output(
  content: string,
  calls: readonly ToolCall[] = [],
): string {
  if (!calls.length) return content;
  const separator = pythonTrim(content) ? '\n\n' : '';
  return `${content}${separator}${calls.map(invocation).join('\n')}`;
}

function systemTurn(
  message: ToolChatMessage,
  tools: readonly ToolDefinition[] = [],
): string {
  const system = message.role === 'system' ? text(message.content) : undefined;
  const parts = tools.length
    ? [toolsBlock(tools), ...(system ? [system] : [])]
    : [system];
  return parts[0] === undefined
    ? ''
    : `<|im_start|>system\n${parts.join('\n\n')}<|im_end|>\n`;
}

export function renderQwen36Conversation(
  messages: readonly ToolChatMessage[],
  tools?: readonly ToolDefinition[],
  choice?: ToolChoice,
): string {
  if (!messages.length) throw rejected('No messages provided.');
  if (hasToolTurns(messages) && !isToolConversation(messages))
    throw rejected('Unsupported conversation for the chat template.');
  const lastQueryIndex = messages.map(({ role }) => role).lastIndexOf('user');
  if (lastQueryIndex === -1) throw rejected('No user query found in messages.');

  let rendered = systemTurn(
    messages[0]!,
    choice === TOOL_CHOICES.NONE ? undefined : tools,
  );
  for (const [index, message] of messages.entries()) {
    if (message.role === 'system') {
      if (index !== 0)
        throw rejected('System message must be at the beginning.');
      continue;
    }
    const content = text(message.content);
    if (message.role === 'user') {
      rendered += `<|im_start|>user\n${content}<|im_end|>\n`;
    } else if (message.role === TOOL_ROLE) {
      if (messages[index - 1]!.role !== TOOL_ROLE)
        rendered += '<|im_start|>user';
      rendered += `\n<tool_response>\n${content}\n</tool_response>`;
      if (messages[index + 1]?.role !== TOOL_ROLE) rendered += '<|im_end|>\n';
    } else if (message.role === 'assistant') {
      rendered += '<|im_start|>assistant\n';
      if (index > lastQueryIndex) rendered += '<think>\n\n</think>\n\n';
      const calls = 'toolCalls' in message ? message.toolCalls : [];
      rendered += `${renderQwen36Output(content, calls)}<|im_end|>\n`;
    } else throw rejected('Unexpected message role.');
  }

  if (rendered.length > MODEL_LIMITS.maxConversationCharacters)
    throw rejected('Unsupported conversation for the chat template.');
  return `${rendered}<|im_start|>assistant\n<think>\n\n</think>\n\n`;
}
