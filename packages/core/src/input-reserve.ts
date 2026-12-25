import { requiresLongInput } from '@gyblos/protocol/batch-channel';
import {
  conversationBytes,
  countedTools,
} from '@gyblos/protocol/request-options';
import { inTurns } from '@gyblos/runtime/turns';

import { DECLARED_ESTIMATE, INPUT_RESERVE } from './constants';
import { textTokenSteps, type textTokenBounds } from './text-tokens';

type Conversation = Parameters<typeof conversationBytes>[0];
type Bound = keyof ReturnType<typeof textTokenBounds>;

function* textsOf(input: Conversation) {
  for (const message of input.messages) {
    yield [message.content, 'toolCallId' in message ? message.toolCallId : ''];
    const calls = 'toolCalls' in message ? message.toolCalls : [];
    for (const call of calls) yield [call.id, call.name, call.arguments];
  }
  for (const tool of countedTools(input) ?? [])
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

const mostTokens = (input: Conversation) =>
  conversationBytes(input) +
  DECLARED_ESTIMATE.templateTokens * input.messages.length;

export async function reservedInputTokens(input: Conversation) {
  return Math.min(
    mostTokens(input),
    INPUT_RESERVE.conversationTokens +
      Math.max(
        typicalTokens(input),
        await inTurns(countedTokens(input, 'ceiling')),
      ),
  );
}

export async function leastPaidInputTokens(input: Conversation) {
  if (requiresLongInput(input)) return reservedInputTokens(input);
  const credible = await inTurns(countedTokens(input, 'credible'));
  return Math.min(
    mostTokens(input),
    Math.max(
      typicalTokens(input),
      Math.ceil(credible * INPUT_RESERVE.shortQuestionShare),
    ),
  );
}
