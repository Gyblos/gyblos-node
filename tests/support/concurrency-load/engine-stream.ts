import { isJsonFields, type JsonFields } from '@gyblos/core/engine-provider';

export interface EngineCall {
  tag: string | null;
  status: number | null;
  startedMs: number;
  firstTextMs: number | null;
  endedMs: number | null;
  activeAtStart: number;
  text: string;
  finish: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  readTokensPerSecond: number | null;
  cut: boolean;
}

const count = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) ? value : null;

function readUsage(event: JsonFields, call: EngineCall) {
  if (isJsonFields(event.usage)) {
    call.inputTokens = count(event.usage.prompt_tokens);
    call.outputTokens = count(event.usage.completion_tokens);
  }
  if (event.done !== true) return;
  call.inputTokens = count(event.prompt_eval_count);
  call.outputTokens = count(event.eval_count);
  call.finish =
    typeof event.done_reason === 'string' ? event.done_reason : null;
  const duration = count(event.prompt_eval_duration);
  if (duration && call.inputTokens)
    call.readTokensPerSecond = call.inputTokens / (duration / 1e9);
}

function readText(event: JsonFields, call: EngineCall) {
  if (typeof event.response === 'string') return event.response;
  const choice: unknown = Array.isArray(event.choices)
    ? event.choices[0]
    : undefined;
  if (!isJsonFields(choice)) return '';
  if (typeof choice.finish_reason === 'string')
    call.finish = choice.finish_reason;
  return isJsonFields(choice.delta) && typeof choice.delta.content === 'string'
    ? choice.delta.content
    : '';
}

export function engineLineReader(call: EngineCall, now: () => number) {
  const decoder = new TextDecoder();
  let pending = '';
  return (part: Uint8Array) => {
    pending += decoder.decode(part, { stream: true });
    const lines = pending.split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines) {
      const data = line.replace(/^data: /, '').trim();
      if (!data.startsWith('{')) continue;
      const event: unknown = JSON.parse(data);
      if (!isJsonFields(event)) continue;
      const text = readText(event, call);
      if (text) call.firstTextMs ??= now();
      call.text += text;
      readUsage(event, call);
    }
  };
}
