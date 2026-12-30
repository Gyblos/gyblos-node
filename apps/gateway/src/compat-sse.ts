import { AGENT_CHAT } from '@gyblos/protocol/constants';

import { LIMITS } from './constants';
import { invalid, parseJson, record } from './contract';

type Emit = (text: string) => void;

export function compatSse(
  event: (value: Record<string, unknown> | null, emit: Emit) => void,
  error: (emit: Emit) => void,
) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const encoder = new TextEncoder();
  let pending = '';
  let done = false;
  let failed = false;
  let remaining: number = LIMITS.answer;
  let output: number = LIMITS.answer;
  function read(chunk?: Uint8Array) {
    if (done) return;
    const parts: string[] = [];
    const emit = (text: string) => {
      const length = encoder.encode(text).byteLength;
      if (length > output - (failed ? 0 : LIMITS.console)) invalid();
      output -= length;
      parts.push(text);
    };
    try {
      remaining -= chunk?.byteLength ?? 0;
      if (remaining < 0) invalid();
      const text = decoder.decode(chunk, { stream: !!chunk });
      const lines = (pending + text + (chunk ? '' : '\n')).split('\n');
      pending = lines.pop() ?? '';
      if (pending.length > LIMITS.fragment) invalid();
      for (const line of lines) {
        if (line.length > LIMITS.fragment) invalid();
        if (!line.startsWith('data:')) continue;
        const data = line.slice('data:'.length).trim();
        if (!data) continue;
        if (data === AGENT_CHAT.STREAM_DONE) {
          event(null, emit);
          done = true;
          break;
        }
        const frame = parseJson(data);
        if (!record(frame) || frame.error) return invalid();
        event(frame, emit);
      }
      if (!chunk && !done) invalid();
    } catch {
      failed = true;
      done = true;
      error(emit);
    }
    if (parts.length) return encoder.encode(parts.join(''));
  }
  return {
    get done() {
      return done;
    },
    get failed() {
      return failed;
    },
    transform: (chunk: Uint8Array) => read(chunk),
    flush: () => read(),
  };
}
