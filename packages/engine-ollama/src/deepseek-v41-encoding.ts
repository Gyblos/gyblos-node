import type { ChatMessage } from '@gyblos/protocol/chat';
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

function rejected(message: string) {
  return new TokenizerError(ENGINE_ERROR_CODES.REJECTED, message);
}

const BOS = '<｜begin▁of▁sentence｜>';
const EOS = '<｜end▁of▁sentence｜>';
const SYSTEM = '<｜System｜>';
const USER = '<｜User｜>';
const ASSISTANT = '<｜Assistant｜>';
const THINKING_END = '</think>';
const DSML = '｜DSML｜';
const TOOLS_HEADER = `## Tools

You have access to a set of tools to help answer the user's question. You can invoke tools by writing a "<${DSML} calls>" block like the following:

<${DSML} calls>
<${DSML} invoke name="$TOOL_NAME">
<${DSML} parameter name="$PARAMETER_NAME" string="true|false">$PARAMETER_VALUE</${DSML} parameter>
...
</${DSML} invoke>
<${DSML} invoke name="$TOOL_NAME2">
...
</${DSML} invoke>
</${DSML} calls>

String parameters should be specified as is and set \`string="true"\`. For all other types (numbers, booleans, arrays, objects), pass the value in JSON format and set \`string="false"\`.

If thinking_mode is enabled (triggered by <think>), you MUST output your complete reasoning inside <think>...</think> BEFORE any tool calls or final response.

Otherwise, output directly after </think> with tool calls or final response.

### Available Tool Schemas

`;
const TOOLS_FOOTER = `

You MUST strictly follow the above defined tool name and parameter schemas to invoke tool calls.
`;
const CONTROL =
  /<｜[^｜\n]*｜>|<\|[^|\n]*\|>|<\/?think>|｜DSML｜|<\/?dsml:|<\/?tool_result>|<\/?image>/u;

function text(content: string) {
  if (CONTROL.test(content))
    throw rejected('Unsupported content for the chat template.');
  return content;
}

function controlFreeJsonValue(value: unknown, depth = 0) {
  if (depth > MODEL_LIMITS.maxToolJsonDepth)
    throw rejected('Unsupported content for the chat template.');
  if (typeof value === 'string') {
    text(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) controlFreeJsonValue(item, depth + 1);
    return;
  }
  if (value && typeof value === 'object')
    for (const [key, item] of Object.entries(value)) {
      text(key);
      controlFreeJsonValue(item, depth + 1);
    }
}

function controlFreeJson(json: string) {
  controlFreeJsonValue(JSON.parse(json));
}

interface Turn {
  role: ChatMessage['role'];
  content: string;
}

function toolsBlock(tools: readonly ToolDefinition[]): string {
  const schemas = tools.map((tool) => {
    text(tool.name);
    if (tool.description !== undefined) text(tool.description);
    const parameters: unknown = JSON.parse(tool.parameters);
    controlFreeJsonValue(parameters);
    const schema = JSON.stringify({
      name: tool.name,
      ...(tool.description !== undefined
        ? { description: tool.description }
        : {}),
      parameters,
    });
    return readPythonJson(schema).text;
  });
  return `\n\n${TOOLS_HEADER}${schemas.join('\n')}${TOOLS_FOOTER}`;
}

function invocation(call: ToolCall): string {
  const parameters = [...(readPythonJson(call.arguments).entries ?? [])].map(
    ([key, value]) =>
      `<${DSML} parameter name="${key}" string="${value.string !== undefined}">${value.string ?? value.text}</${DSML} parameter>`,
  );
  return `<${DSML} invoke name="${call.name}">\n${parameters.join('\n')}\n</${DSML} invoke>`;
}

export function renderDeepSeekV41Output(
  content: string,
  calls: readonly ToolCall[] = [],
): string {
  text(content);
  for (const call of calls) controlFreeJson(call.arguments);
  if (!calls.length) return content;
  return `${content}\n\n<${DSML} calls>\n${calls.map(invocation).join('\n')}\n</${DSML} calls>`;
}

function toolResults(
  calls: readonly ToolCall[],
  answers: readonly ToolChatMessage[],
): string {
  const results = new Map<string, string>();
  for (const message of answers)
    if ('toolCallId' in message)
      results.set(message.toolCallId, text(message.content));
  return calls
    .map((call) => `<tool_result>${results.get(call.id)}</tool_result>`)
    .join('\n\n');
}

function conversationTurns(messages: readonly ToolChatMessage[]): Turn[] {
  const turns: Turn[] = [];
  for (const [index, message] of messages.entries()) {
    if (message.role === TOOL_ROLE) continue;
    const previous = turns.at(-1);
    const content = text(message.content);
    if ('toolCalls' in message) {
      turns.push(
        {
          role: 'assistant',
          content: renderDeepSeekV41Output(content, message.toolCalls),
        },
        {
          role: 'user',
          content: toolResults(
            message.toolCalls,
            messages.slice(index + 1, index + 1 + message.toolCalls.length),
          ),
        },
      );
    } else if (message.role === 'user' && previous?.role === 'user')
      previous.content += `\n\n${content}`;
    else turns.push({ role: message.role, content });
  }
  return turns;
}

export function renderDeepSeekV41Conversation(
  messages: readonly ToolChatMessage[],
  tools?: readonly ToolDefinition[],
  choice?: ToolChoice,
): string {
  if (!messages.length) throw rejected('No messages provided.');
  if (hasToolTurns(messages) && !isToolConversation(messages))
    throw rejected('Unsupported conversation for the chat template.');

  const turns = conversationTurns(messages);
  const offered = choice === TOOL_CHOICES.NONE ? undefined : tools;
  if (offered?.length) {
    if (turns[0]!.role !== 'system')
      turns.unshift({ role: 'system', content: '' });
    turns[0]!.content += toolsBlock(offered);
  }
  let rendered = BOS;
  for (const [index, turn] of turns.entries()) {
    if (turn.role === 'system') {
      if (index !== 0)
        throw rejected('System message must be at the beginning.');
      rendered += SYSTEM + turn.content;
    } else if (turn.role === 'user') {
      rendered += USER + turn.content;
      if (index + 1 === turns.length || turns[index + 1]!.role === 'assistant')
        rendered += ASSISTANT + THINKING_END;
    } else if (turn.role === 'assistant') rendered += turn.content + EOS;
    else throw rejected('Unexpected message role.');
  }

  if (rendered.length > MODEL_LIMITS.maxConversationCharacters)
    throw rejected('Unsupported conversation for the chat template.');
  return rendered;
}
