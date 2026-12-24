import { requiresLongInput } from '@gyblos/protocol/batch-channel';
import {
  conversationBytes,
  type ToolChatMessage,
  type ToolDefinition,
} from '@gyblos/protocol/tools';
import { inTurns } from '@gyblos/runtime/turns';

import { DECLARED_ESTIMATE, INPUT_RESERVE } from './constants';
import { textTokenSteps, type textTokenBounds } from './text-tokens';

type Conversation = {
  messages: readonly ToolChatMessage[];
  tools?: readonly ToolDefinition[] | undefined;
};
type Bound = keyof ReturnType<typeof textTokenBounds>;

function* textsOf({ messages, tools = [] }: Conversation) {
  for (const message of messages) {
    yield [message.content, 'toolCallId' in message ? message.toolCallId : ''];
    const calls = 'toolCalls' in message ? message.toolCalls : [];
    for (const call of calls) yield [call.id, call.name, call.arguments];
  }
  for (const tool of tools)
    yield [tool.name, tool.description ?? '', tool.parameters];
}

function* countedTokens(input: Conversation, bound: Bound) {
  let tokens = 0;
  for (const texts of textsOf(input)) {
    tokens += INPUT_RESERVE.messageTokens;
    for (const text of texts) tokens += (yield* textTokenSteps(text))[bound];
  }
  return tokens;
}

const typicalTokens = (input: Conversation) =>
  Math.ceil(conversationBytes(input) / DECLARED_ESTIMATE.bytesPerToken);

export async function reservedInputTokens(input: Conversation) {
  return Math.min(
    conversationBytes(input) +
      DECLARED_ESTIMATE.templateTokens * input.messages.length,
    Math.max(
      typicalTokens(input),
      await inTurns(countedTokens(input, 'ceiling')),
    ),
  );
}

export async function leastPaidInputTokens(input: Conversation) {
  return requiresLongInput(input)
    ? reservedInputTokens(input)
    : Math.max(
        typicalTokens(input),
        Math.ceil(
          (await inTurns(countedTokens(input, 'credible'))) *
            INPUT_RESERVE.shortQuestionShare,
        ),
      );
}
