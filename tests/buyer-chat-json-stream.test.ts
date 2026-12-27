import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';

import { CHAT_INPUT_BYTES } from '@gyblos/buyer/constants';
import { main } from '@gyblos/node-app/buyer-chat-cli';

const approvedPayment = {
  verdict: 'approved',
  chargedAtomic: null,
  refundedAtomic: null,
  session: { approvedAtomic: '5', cumulativeAtomic: '5', depositAtomic: '12' },
};
const terminal = JSON.stringify({
  choices: [{ delta: {}, finish_reason: 'stop' }],
  usage: { prompt_tokens: 2, completion_tokens: 3 },
  gyblos_payment: approvedPayment,
});
const delta = JSON.stringify({
  choices: [{ delta: { content: 'Hello' }, finish_reason: null }],
});
const answered = `data: ${delta}\n\ndata: ${terminal}\n\ndata: [DONE]\n\n`;
const events = { 'content-type': 'text/event-stream' };

interface StreamDocument {
  ok: boolean;
  code?: string;
  data?: { text?: string };
  detail?: { code?: string | null; gyblos_never_sent?: boolean };
}

async function chatJson(prompts: string[], request: typeof fetch) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let requests = 0;
  const previous = process.exitCode;
  await main(
    {
      start: async () => ({
        chat: {
          model: 'stream-model',
          maxTokens: 8,
          maxAtomic: '500',
          session: {
            depositAtomic: '1000',
            lifetimeMs: 3600000,
            withdrawDelaySeconds: 300,
          },
          request: async (input, init) => {
            requests++;
            return request(input, init);
          },
        },
        close: async () => {},
      }),
      input: Readable.from(prompts.map((prompt) => `${prompt}\n`)),
      output: new Writable({
        write(chunk: Buffer, _encoding, done) {
          stdout.push(chunk.toString());
          done();
        },
      }),
      progress: (text) => stderr.push(text),
    },
    ['--json'],
  );
  const exitCode = process.exitCode;
  process.exitCode = previous;
  const lines = stdout
    .join('')
    .split('\n')
    .filter((line) => line !== '');
  return {
    documents: lines.map((line) => JSON.parse(line) as StreamDocument),
    stderr: stderr.join(''),
    requests,
    exitCode,
  };
}

void test('buyer chat --json writes only result documents to stdout; the conversation goes to stderr', async () => {
  const result = await chatJson(['hello', '/exit'], async () =>
    Promise.resolve(new Response(answered, { status: 200, headers: events })),
  );
  assert.equal(result.documents.length, 1);
  assert.equal(result.documents[0]?.ok, true);
  assert.equal(result.documents[0]?.data?.text, 'Hello');
  assert.match(result.stderr, /^Model: stream-model$/m);
  assert.match(result.stderr, /Hello/);
  assert.match(result.stderr, /You: /);
});

void test('buyer chat --json writes one failure document for a question rejected before sending', async () => {
  const result = await chatJson(
    ['x'.repeat(CHAT_INPUT_BYTES + 1), '/exit'],
    () => assert.fail('no request expected'),
  );
  assert.equal(result.requests, 0);
  assert.equal(result.documents.length, 1);
  assert.equal(result.documents[0]?.ok, false);
  assert.equal(result.documents[0]?.detail?.code, 'BUYER_CHAT_REJECTED');
  assert.equal(result.documents[0]?.detail?.gyblos_never_sent, true);
  assert.match(result.stderr, /Question rejected before sending/);
});

void test('buyer chat --json writes one failure document for an uncertain turn and nothing else to stdout', async () => {
  const result = await chatJson(['hello', '/exit'], async () =>
    Promise.resolve(new Response(null, { status: 200, headers: events })),
  );
  assert.equal(result.documents.length, 1);
  assert.equal(result.documents[0]?.ok, false);
  assert.equal(result.documents[0]?.detail?.code, null);
});

async function terminalChat(
  terminals: { stdin: boolean; stderr: boolean },
  prompts: string[],
) {
  const modes: boolean[] = [];
  const bodies: string[] = [];
  const piped = Readable.from(prompts.map((prompt) => `${prompt}\n`));
  const input = terminals.stdin
    ? Object.assign(piped, {
        isTTY: true,
        setRawMode(mode: boolean) {
          modes.push(mode);
          return input;
        },
      })
    : piped;
  const tty = Object.getOwnPropertyDescriptor(process.stderr, 'isTTY');
  const ownWrite = Object.getOwnPropertyDescriptor(process.stderr, 'write');
  Object.defineProperty(process.stderr, 'isTTY', {
    value: terminals.stderr,
    configurable: true,
  });
  Object.defineProperty(process.stderr, 'write', {
    value: () => true,
    configurable: true,
    writable: true,
  });
  const previous = process.exitCode;
  try {
    await main(
      {
        start: async () => ({
          chat: {
            model: 'stream-model',
            maxTokens: 8,
            maxAtomic: '0',
            request: async (_input, init) => {
              bodies.push(String(init?.body));
              return new Response(answered, { status: 200, headers: events });
            },
          },
          close: async () => {},
        }),
        input,
        output: new Writable({
          write(_chunk: Buffer, _encoding, done) {
            done();
          },
        }),
      },
      ['--json'],
    );
  } finally {
    process.exitCode = previous;
    if (ownWrite) Object.defineProperty(process.stderr, 'write', ownWrite);
    else Reflect.deleteProperty(process.stderr, 'write');
    if (tty) Object.defineProperty(process.stderr, 'isTTY', tty);
    else Reflect.deleteProperty(process.stderr, 'isTTY');
  }
  return { modes, bodies };
}

void test('buyer chat --json reads a terminal in raw mode when stdin and stderr are terminals, so a long pasted question is not cut by the line discipline', async () => {
  const { modes } = await terminalChat({ stdin: true, stderr: true }, [
    '/exit',
  ]);
  assert.equal(modes[0], true);
});

void test('buyer chat --json leaves a piped stderr without terminal handling', async () => {
  const { modes } = await terminalChat({ stdin: true, stderr: false }, [
    '/exit',
  ]);
  assert.deepEqual(modes, []);
});

void test('buyer chat --json sends a piped question unchanged when only stderr is a terminal, escape sequences included', async () => {
  const { bodies } = await terminalChat({ stdin: false, stderr: true }, [
    'Explain this log: \x1b[31mERROR\x1b[0m',
    '/exit',
  ]);
  assert.equal(bodies.length, 1);
  assert.ok(bodies[0]!.includes('\\u001b[31mERROR\\u001b[0m'), bodies[0]);
});
