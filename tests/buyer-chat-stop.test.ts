import assert from 'node:assert/strict';
import test from 'node:test';

import { chatSession } from '@gyblos/node-app/buyer-chat-cli';

const event = (body: unknown) => `data: ${JSON.stringify(body)}\n\n`;
const fragment = event({
  choices: [{ delta: { content: 'part' }, finish_reason: null }],
});
const settled =
  event({
    choices: [{ delta: {}, finish_reason: 'stop' }],
    usage: { prompt_tokens: 2, completion_tokens: 1 },
    gyblos_payment: {
      verdict: 'approved',
      chargedAtomic: null,
      refundedAtomic: null,
      session: {
        approvedAtomic: '5',
        cumulativeAtomic: '5',
        depositAtomic: '12',
      },
    },
  }) + 'data: [DONE]\n\n';

async function interrupted(running: boolean, ending = settled, json = false) {
  const interrupt = new AbortController();
  const output: string[] = [];
  const documents: string[] = [];
  let aborted = 0;
  let stops = 0;
  let asked = 0;
  const encoder = new TextEncoder();
  let body: ReadableStreamDefaultController<Uint8Array> | undefined;
  await chatSession({
    model: 'synthetic',
    maxTokens: 8,
    maxAtomic: '10',
    json,
    document: (text) => void documents.push(text),
    signal: interrupt.signal,
    stop() {
      stops++;
      if (running) {
        body!.enqueue(encoder.encode(ending));
        body!.close();
      }
      return running;
    },
    read: async () => {
      asked++;
      return 'question';
    },
    write(text) {
      output.push(text);
      if (text === 'part') interrupt.abort();
    },
    request: async (_url, init) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            body = controller;
            init?.signal?.addEventListener('abort', () => {
              aborted++;
              controller.error(new Error('aborted'));
            });
            controller.enqueue(encoder.encode(fragment));
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      ),
  });
  return { text: output.join(''), documents, aborted, stops, asked };
}

void test('interrupting a paid answer waits for its charge and says it was stopped', async () => {
  const run = await interrupted(true);
  assert.equal(run.aborted, 0);
  assert.equal(run.stops, 1);
  assert.equal(run.asked, 1);
  assert.match(run.text, /Stopped\. You pay for the text you received\.\n/u);
  assert.match(run.text, /Approved this question: 5 atomic units/u);
  assert.doesNotMatch(run.text, /may have been sent/u);
});

void test('the JSON document of a stopped answer says so', async () => {
  const run = await interrupted(true, settled, true);
  const parsed: unknown = JSON.parse(run.documents.join(''));
  assert.match(JSON.stringify(parsed), /"text":"part"/u);
  assert.match(JSON.stringify(parsed), /"stopped":true/u);
});

const declined = (proof: object) =>
  event({
    error: {
      code: 'PAYMENT_SESSION_REQUEST_DECLINED',
      message: 'declined',
      ...proof,
    },
  });

void test('interrupting before any text says nothing was charged once the buyer proved it', async () => {
  const run = await interrupted(true, declined({ gyblos_uncharged: true }));
  assert.match(run.text, /Stopped\. Nothing was charged\.\n/u);
  assert.doesNotMatch(run.text, /may have been sent|Error:/u);
});

void test('interrupting an answer that only the seller calls declined never says that nothing was charged', async () => {
  for (const proof of [{}, { gyblos_uncharged: false }]) {
    const run = await interrupted(true, declined(proof));
    assert.doesNotMatch(run.text, /Nothing was charged/u);
    assert.match(run.text, /Error: PAYMENT_SESSION_REQUEST_DECLINED/u);
    assert.match(run.text, /may have been sent/u);
  }
});

void test('interrupting a question no seller is answering aborts it at once', async () => {
  const run = await interrupted(false);
  assert.equal(run.aborted, 1);
  assert.equal(run.stops, 1);
  assert.doesNotMatch(run.text, /Stopped/u);
  assert.match(run.text, /may have been sent/u);
});

void test('the JSON document of a question that was not charged always says why it ended', async () => {
  const message = 'The selected seller or channel is busy.';
  const documents: string[] = [];
  await chatSession({
    model: 'synthetic',
    maxTokens: 8,
    maxAtomic: '10',
    json: true,
    document: (text) => void documents.push(text),
    read: async () => 'question',
    write: () => {},
    request: async () =>
      Response.json(
        {
          error: {
            code: 'BUYER_ROUTING_BUSY',
            message,
            gyblos_never_sent: false,
            gyblos_uncharged: true,
          },
        },
        { status: 429 },
      ),
  });
  const parsed: unknown = JSON.parse(documents.join(''));
  assert.ok(parsed && typeof parsed === 'object' && 'message' in parsed);
  assert.equal(parsed.message, message);
});
