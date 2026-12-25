import assert from 'node:assert/strict';
import test from 'node:test';

import { chatTurn, type ChatTurnOptions } from '@gyblos/buyer/chat-cli-turn';
import { CHAT_TURN_STATUSES } from '@gyblos/buyer/constants';
import { chatSession } from '@gyblos/node-app/buyer-chat-cli';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';

const terminal = JSON.stringify({
  choices: [{ delta: {}, finish_reason: 'stop' }],
  usage: { prompt_tokens: 2, completion_tokens: 3 },
});
const delta = JSON.stringify({
  choices: [{ delta: { content: 'Hello' }, finish_reason: null }],
});
const stream = (body: string) =>
  new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
const setup = () => {
  const output: string[] = [];
  const options: ChatTurnOptions = {
    model: 'synthetic',
    maxTokens: 8,
    prompt: 'example',
    write: (text) => output.push(text),
  };
  return { options, output };
};

void test('chat sends the requested effort and keeps reasoning out of history', async () => {
  const { options, output } = setup();
  const thought = JSON.stringify({
    choices: [{ delta: { reasoning: 'thought' }, finish_reason: null }],
  });
  let body: unknown;
  const result = await chatTurn(
    { ...options, reasoning: REASONING_LEVELS.LOW },
    async (_, init) => {
      body = JSON.parse(String(init?.body));
      return stream(
        `data: ${thought}\n\ndata: ${delta}\n\ndata: ${terminal}\n\ndata: [DONE]\n\n`,
      );
    },
  );
  assert.ok(
    body &&
      typeof body === 'object' &&
      'reasoning_effort' in body &&
      body.reasoning_effort === 'low',
  );
  assert.match(output.join(''), /thought/);
  assert.equal(
    result.status === CHAT_TURN_STATUSES.COMPLETE && result.text,
    'Hello',
  );
});

void test('chat says which level answered when no seller offers the requested one', async () => {
  const { options } = setup();
  const lower = JSON.stringify({
    ...JSON.parse(terminal),
    gyblos_reasoning_level: REASONING_LEVELS.OFF,
  });
  const result = await chatTurn(
    { ...options, reasoning: REASONING_LEVELS.HIGH },
    async () => stream(`data: ${delta}\n\ndata: ${lower}\n\ndata: [DONE]\n\n`),
  );
  assert.equal(result.reasoningLevel, REASONING_LEVELS.OFF);
  const session = async (json: boolean) => {
    const prompts = ['hello', '/exit'];
    const printed: string[] = [];
    await chatSession({
      ...options,
      maxAtomic: '0',
      request: fetch,
      json,
      read: async () => prompts.shift(),
      write: (text) => void printed.push(text),
      turn: async () => result,
    });
    return printed.join('');
  };
  assert.match(await session(false), /Reasoning level used: off/);
  assert.match(await session(true), /"reasoningLevel":"off"/);
});
