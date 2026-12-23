import type { Writable } from 'node:stream';
import { getTestContext } from 'node:test';

import { LOCALHOST } from '@gyblos/config';

import { CLI_E2E_PASS } from './cli-e2e-pass-constants';

const ANSWER_ROUTES = /\/(channel-chat|chat\/completions|messages|responses)$/;
const FIRST_WORD = /"(content|text|delta)"\s*:\s*"(?!")/;

export type CliE2eRecord =
  | {
      kind: 'command';
      test: string;
      args: readonly string[];
      firstMs: number | null;
      code: number | null;
    }
  | { kind: 'question'; test: string; status: number; firstMs: number | null }
  | { kind: 'chain'; test: string };

function record(entry: CliE2eRecord) {
  process.stdout.write(`\n${CLI_E2E_PASS.mark} ${JSON.stringify(entry)}\n`);
}

function currentTest() {
  return getTestContext()?.name ?? '';
}

export function recordChain() {
  record({ kind: 'chain', test: currentTest() });
}

export function recordCommand(args: readonly string[], stdin: Writable) {
  const test = currentTest();
  const started = performance.now();
  let firstMs: number | null = null;
  let asked: number | undefined;
  const chat = args[0] === 'buyer' && args[1] === 'chat';
  const answered = (ms: number | null) =>
    record({
      kind: 'question',
      test,
      status: ms === null ? 0 : 200,
      firstMs: ms,
    });
  if (chat) {
    const write = stdin.write.bind(stdin);
    stdin.write = ((line: string) => {
      if (!line.startsWith('/')) asked = performance.now();
      return write(line);
    }) as typeof stdin.write;
  }
  return {
    output(text: string, stdout: boolean) {
      firstMs ??= performance.now() - started;
      if (asked === undefined || !stdout || !text.trim()) return;
      answered(performance.now() - asked);
      asked = undefined;
    },
    exit(code: number | null) {
      if (asked !== undefined) answered(null);
      record({ kind: 'command', test, args, firstMs, code });
    },
  };
}

function timed(response: Response, test: string, started: number) {
  const { status } = response;
  let done = false;
  let seen = '';
  const finish = (firstMs: number | null) => {
    if (done) return;
    done = true;
    record({ kind: 'question', test, status, firstMs });
  };
  if (!response.ok || !response.body) {
    finish(null);
    return response;
  }
  const decoder = new TextDecoder();
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        if (!done) {
          seen += decoder.decode(chunk, { stream: true });
          if (FIRST_WORD.test(seen)) finish(performance.now() - started);
        }
        controller.enqueue(chunk);
      },
      flush: () => finish(null),
    }),
  );
  return new Response(body, {
    status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

{
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (
      init?.method !== 'POST' ||
      url.hostname !== LOCALHOST ||
      !ANSWER_ROUTES.test(url.pathname)
    )
      return original(input, init);
    const test = currentTest();
    const started = performance.now();
    return timed(await original(input, init), test, started);
  };
}
