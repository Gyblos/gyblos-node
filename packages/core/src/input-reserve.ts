import {
  conversationBytes,
  type ToolChatMessage,
  type ToolDefinition,
} from '@gyblos/protocol/tools';

import { DECLARED_ESTIMATE, INPUT_RESERVE } from './constants';
import { WORD_PIECES } from './word-pieces';

const PART =
  /(?<blanks> +|\t+|\n+|\r+)|(?<word>[A-ZА-ЯЁ]?(?:[a-z]+|[а-яё]+)|[A-ZА-ЯЁ]+|[一-鿿]+)|(?<kana>[ぁ-ヿ])|(?<accented>[à-ÿ])|[^]/gu;
const AFTER_BLANK = /[!-/:-~А-яЁё]/;
const JOINING = /[._/('"\-\t]/;
const CAPITAL = /^[A-ZА-ЯЁ]/;
const CAPITALS = /^[A-ZА-ЯЁ]{2}/;
const HAN = /^[一-鿿]/;
const encoder = new TextEncoder();
const bytes = (text: string) =>
  text <= '\u007f' ? text.length : encoder.encode(text).length;

function wordTokens(word: string) {
  const letters = word.toLowerCase();
  const longest = CAPITALS.test(word)
    ? INPUT_RESERVE.capitalLetters
    : INPUT_RESERVE.pieceLetters;
  let tokens = CAPITAL.test(word) ? INPUT_RESERVE.capitalTokens : 0;
  for (let at = 0; at < letters.length;) {
    let end = Math.min(letters.length, at + longest);
    while (end > at + 1 && !WORD_PIECES.has(letters.slice(at, end))) end--;
    const piece = letters.slice(at, end);
    tokens += HAN.test(piece) && !WORD_PIECES.has(piece) ? bytes(piece) : 1;
    at = end;
  }
  return tokens;
}
function joinTokens(word: string, before: string) {
  if (HAN.test(word)) return before === ' ' ? INPUT_RESERVE.hanJoinTokens : 0;
  return JOINING.test(before) ? INPUT_RESERVE.joinTokens : 0;
}
function partTokens({ 0: part, groups = {}, index, input }: RegExpExecArray) {
  const { blanks, word, kana, accented } = groups;
  if (word) return wordTokens(word) + joinTokens(word, input[index - 1] ?? '');
  if (blanks)
    return blanks === ' ' && AFTER_BLANK.test(input[index + 1] ?? '')
      ? 0
      : Math.ceil(blanks.length / INPUT_RESERVE.blanksPerToken);
  if (kana) return INPUT_RESERVE.kanaTokens;
  return accented ? 1 : bytes(part);
}
function textTokens(text: string) {
  let tokens = 0;
  for (const part of text.matchAll(PART)) tokens += partTokens(part);
  return tokens;
}
function messageTokens(message: ToolChatMessage) {
  const calls = 'toolCalls' in message ? message.toolCalls : [];
  const answered = 'toolCallId' in message ? message.toolCallId : '';
  return calls.reduce(
    (sum, call) =>
      sum +
      INPUT_RESERVE.messageTokens +
      textTokens(call.id) +
      textTokens(call.name) +
      textTokens(call.arguments),
    INPUT_RESERVE.messageTokens +
      textTokens(answered) +
      textTokens(message.content),
  );
}
const toolTokens = (tool: ToolDefinition) =>
  INPUT_RESERVE.messageTokens +
  textTokens(tool.name) +
  textTokens(tool.description ?? '') +
  textTokens(tool.parameters);

export function reservedInputTokens(input: {
  messages: readonly ToolChatMessage[];
  tools?: readonly ToolDefinition[] | undefined;
}) {
  const size = conversationBytes(input);
  const tokens =
    input.messages.reduce((sum, message) => sum + messageTokens(message), 0) +
    (input.tools ?? []).reduce((sum, tool) => sum + toolTokens(tool), 0);
  return Math.min(
    size + DECLARED_ESTIMATE.templateTokens * input.messages.length,
    Math.max(
      Math.ceil(size / DECLARED_ESTIMATE.bytesPerToken),
      Math.ceil(tokens),
    ),
  );
}
