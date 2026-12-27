import type { ChatTokenizer } from '@gyblos/protocol/engine';
import {
  TOOL_ROLE,
  type ToolCall,
  type ToolChatMessage,
  type ToolChoice,
  type ToolDefinition,
} from '@gyblos/protocol/tools';

export interface SentCall {
  readonly id: string;
  readonly function: { readonly name: string; readonly arguments: string };
}
interface SentMessage {
  readonly role: string;
  readonly content: string | null;
  readonly tool_calls?: readonly SentCall[];
  readonly tool_call_id?: string;
}
export interface SentChat {
  readonly messages: readonly SentMessage[];
  readonly tools?: readonly {
    readonly function: {
      readonly name: string;
      readonly description?: string;
      readonly parameters: unknown;
    };
  }[];
  readonly tool_choice?:
    string | { readonly function: { readonly name: string } };
}

function messageOf(sent: SentMessage): ToolChatMessage {
  const content = sent.content ?? '';
  if (sent.role === TOOL_ROLE)
    return { role: TOOL_ROLE, content, toolCallId: sent.tool_call_id! };
  if (sent.tool_calls)
    return {
      role: 'assistant',
      content,
      toolCalls: sent.tool_calls.map((call) => ({
        id: call.id,
        ...call.function,
      })),
    };
  return { role: sent.role as 'system' | 'user' | 'assistant', content };
}
const toolsOf = (sent: SentChat['tools']): ToolDefinition[] | undefined =>
  sent?.map(({ function: { parameters, ...named } }) => ({
    ...named,
    parameters: JSON.stringify(parameters),
  }));

export function recountInput(meter: ChatTokenizer, chat: SentChat): number {
  const choice = chat.tool_choice;
  return meter.chat(
    chat.messages.map(messageOf),
    toolsOf(chat.tools),
    typeof choice === 'object'
      ? { name: choice.function.name }
      : (choice as ToolChoice | undefined),
  );
}

export function recountOutput(
  meter: ChatTokenizer,
  text: string,
  calls: readonly ToolCall[],
): number {
  return calls.length ? meter.output!(text, calls) : meter.count(text);
}
