import type { ToolCall } from '@gyblos/protocol/tools';

import { compatSse } from './compat-sse';
import { ERRORS, STATUS } from './constants';
import { invalid, record } from './contract';
import {
  collectCalls,
  header,
  messagesError,
  messageText,
  messageUsage,
  onlyChoice,
  terminal,
  toolBlocks,
} from './messages-output';
import { usage, type Counts } from './usage';

export { messagesChat } from './messages-input';
export { messagesError, messagesReply } from './messages-output';

type Row = Record<string, unknown>;
type Emit = (value: string) => void;

function event(type: string, fields: Row = {}) {
  return (
    'event: ' + type + '\ndata: ' + JSON.stringify({ type, ...fields }) + '\n\n'
  );
}

function contentBlocks() {
  let index = -1;
  let current: string | undefined;
  function close(emit: Emit) {
    if (current) emit(event('content_block_stop', { index }));
    current = undefined;
  }
  function start(emit: Emit, block: Row) {
    close(emit);
    index++;
    emit(event('content_block_start', { index, content_block: block }));
  }
  function piece(emit: Emit, value: string, thinking: boolean) {
    const type = thinking ? 'thinking' : 'text';
    if (type !== current) {
      start(
        emit,
        thinking ? { type, thinking: '', signature: '' } : { type, text: '' },
      );
      current = type;
    }
    const delta = thinking
      ? { type: 'thinking_delta', thinking: value }
      : { type: 'text_delta', text: value };
    emit(event('content_block_delta', { index, delta }));
  }
  return {
    text(emit: Emit, values: ReturnType<typeof messageText>) {
      if (values.thinking) piece(emit, values.thinking, true);
      if (values.text) piece(emit, values.text, false);
    },
    end(emit: Emit, tools: ReturnType<typeof toolBlocks>) {
      if (index < 0 && !tools.length) piece(emit, '', false);
      close(emit);
      for (const { input, ...tool } of tools) {
        start(emit, { ...tool, input: {} });
        const delta = {
          type: 'input_json_delta',
          partial_json: JSON.stringify(input),
        };
        emit(event('content_block_delta', { index, delta }));
        emit(event('content_block_stop', { index }));
      }
    },
  };
}

export function messagesStream(chat: Row) {
  const message = header(chat);
  const blocks = contentBlocks();
  const calls: ToolCall[] = [];
  let started = false;
  let finish: ReturnType<typeof terminal> | undefined;
  let tokens: Counts | null = null;
  function receive(value: Row | null, emit: Emit) {
    if (value === null) {
      if (!finish) return invalid();
      blocks.end(emit, toolBlocks(chat, calls));
      emit(
        event('message_delta', { delta: finish, usage: messageUsage(tokens) }),
      );
      emit(event('message_stop'));
      return;
    }
    const counts = usage(value, tokens);
    if (counts) tokens = counts;
    if (
      counts &&
      (value.choices === undefined ||
        (Array.isArray(value.choices) && !value.choices.length))
    )
      return;
    const choice = onlyChoice(value);
    if (finish || !record(choice.delta)) return invalid();
    if (!started) {
      started = true;
      emit(
        event('message_start', {
          message: {
            ...message,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: messageUsage(null),
          },
        }),
      );
    }
    collectCalls(calls, choice.delta.tool_calls, true);
    blocks.text(emit, messageText(chat, choice.delta));
    if (choice.finish_reason != null) finish = terminal(chat, choice, calls);
  }
  return compatSse(receive, (emit) => {
    emit(event('error', messagesError(STATUS.PROVIDER, ERRORS.UPSTREAM)));
  });
}
