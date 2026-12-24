import {
  conversationBytes,
  type ToolChatMessage,
  type ToolDefinition,
} from '@gyblos/protocol/tools';

import { DECLARED_ESTIMATE, INPUT_RESERVE } from './constants';

const PIECE = /[A-Z]?[a-z]+|[A-Z]+|[0-9]|\s*\n\s*|[^\S\n]+|[^\sA-Za-z0-9]/gu;
const CAPITALS = /^[A-Z]+$/;
const LETTERS = /^[A-Za-z]/;
const ASCII = /^[\0-\x7f]/;

function pieceTokens(piece: string) {
  if (piece === ' ') return 0;
  if (CAPITALS.test(piece))
    return Math.ceil(piece.length / INPUT_RESERVE.capitalsPerToken);
  if (LETTERS.test(piece))
    return Math.ceil(piece.length / INPUT_RESERVE.lettersPerToken);
  return ASCII.test(piece) ? 1 : piece.length;
}
function textTokens(text: string) {
  let tokens = 0;
  for (const [piece] of text.matchAll(PIECE)) tokens += pieceTokens(piece);
  return tokens;
}
function messageTokens(message: ToolChatMessage) {
  const calls = 'toolCalls' in message ? message.toolCalls : [];
  return calls.reduce(
    (sum, call) =>
      sum +
      INPUT_RESERVE.messageTokens +
      textTokens(call.name) +
      textTokens(call.arguments),
    INPUT_RESERVE.messageTokens + textTokens(message.content),
  );
}
const toolTokens = (tool: ToolDefinition) =>
  INPUT_RESERVE.messageTokens +
  textTokens(tool.name) +
  textTokens(tool.description ?? '') +
  textTokens(tool.parameters);

export function reservedInputTokens(
  input: {
    messages: readonly ToolChatMessage[];
    tools?: readonly ToolDefinition[] | undefined;
  },
  ceiling: number,
) {
  const tokens =
    input.messages.reduce((sum, message) => sum + messageTokens(message), 0) +
    (input.tools ?? []).reduce((sum, tool) => sum + toolTokens(tool), 0);
  return Math.min(
    ceiling,
    Math.max(
      Math.ceil(conversationBytes(input) / DECLARED_ESTIMATE.bytesPerToken),
      Math.ceil(tokens * INPUT_RESERVE.margin),
    ),
  );
}
