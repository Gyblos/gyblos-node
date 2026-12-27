import { createInterface } from 'node:readline/promises';
import type { Readable, Writable } from 'node:stream';
import { setImmediate as streamEvents } from 'node:timers/promises';

const QUESTION_PROMPT = '\nYou: ';

const isTerminal = (stream: object) =>
  'isTTY' in stream && stream.isTTY === true;

export function chatInput(
  source: Readable,
  output: Writable,
  answers: Writable,
  signal: AbortSignal,
) {
  const terminal = isTerminal(source);
  const input = createInterface({
    input: source,
    output,
    terminal: terminal && isTerminal(output),
  });
  const piped = terminal ? undefined : input[Symbol.asyncIterator]();
  let unread = false;
  const readerLeft = () => {
    unread = true;
  };
  answers.once('close', readerLeft);
  const question = async () => {
    if (!piped) return input.question(QUESTION_PROMPT, { signal });
    output.write(QUESTION_PROMPT);
    const line = await piped.next();
    return line.done ? undefined : line.value;
  };
  return {
    onInterrupt: (listener: () => void) => input.on('SIGINT', listener),
    async read(): Promise<string | undefined> {
      try {
        const line = await question();
        await streamEvents();
        return unread ? undefined : line;
      } catch {
        return undefined;
      }
    },
    close() {
      answers.off('close', readerLeft);
      input.close();
    },
  };
}
