import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ROUTES } from '@gyblos/config';
import { createOllama } from '@gyblos/engine-ollama';
import { MODEL } from '@gyblos/engine-ollama/constants';
import {
  createSecondCallScanner,
  createToolStreamSplitter,
} from '@gyblos/engine-ollama/tool-template';

const TOOLS = [{ name: 'get_time', parameters: '{"type":"object"}' }];
const CALL = '<tool_call>\n{"name": "get_time", "arguments": {}}\n</tool_call>';
const SIZES = [1, 2, 3, 7, 11, 12, 13, 64, 1000];

const split = (text: string, size: number) =>
  Array.from({ length: Math.ceil(text.length / size) }, (_, index) =>
    text.slice(index * size, (index + 1) * size),
  );

async function generate(answer: string, size: number) {
  const frames = [
    ...split(answer, size).map((response) => ({ response, done: false })),
    {
      response: '',
      done: true,
      done_reason: 'stop',
      prompt_eval_count: 1,
      eval_count: 1,
      total_duration: 1,
      load_duration: 0,
      prompt_eval_duration: 0,
      eval_duration: 1,
    },
  ];
  const released: string[] = [];
  const result = await createOllama('http://127.0.0.1:11434', async (url) =>
    String(url).endsWith(ROUTES.ollamaTags)
      ? Response.json({
          models: [{ name: MODEL.name, digest: MODEL.digest }],
        })
      : new Response(
          frames
            .map((frame) => JSON.stringify({ model: MODEL.name, ...frame }))
            .join('\n') + '\n',
        ),
  ).generate({
    messages: [{ role: 'user', content: 'Time?' }],
    tools: TOOLS,
    options: { parallel_tool_calls: false },
    maxTokens: 100,
    onText: async (fragment) => {
      released.push(fragment);
    },
  });
  return { result, released: released.join('') };
}

void test('the second call is found once however the tags are split', () => {
  for (const raw of [
    `Now.\n${CALL}\n<tool_call>\n{}`,
    `${CALL}<tool_call>${CALL}`,
    `<tool_call> <tool_call> </tool_call> words <tool_call>`,
    `</tool_call><tool_call>`,
    `${CALL}\n<tool_cal`,
    `<tool_call><tool_call>`,
  ]) {
    const end = raw.indexOf('</tool_call>');
    const next = end === -1 ? -1 : raw.indexOf('<tool_call>', end);
    for (const size of SIZES) {
      const scan = createSecondCallScanner();
      const found = split(raw, size).flatMap((part) => scan(part) ?? []);
      assert.deepEqual(found, next === -1 ? [] : [next], `${size}: ${raw}`);
    }
  }
});

void test('a second call cuts the answer to its first call however it is split', async () => {
  for (const size of SIZES) {
    const { result, released } = await generate(`Now.\n${CALL}\n${CALL}`, size);
    assert.equal(released, 'Now.');
    assert.equal(result.text, 'Now.');
    assert.equal(result.uncounted, true);
    assert.equal(result.toolCalls?.length, 1);
  }
});

void test('a malformed first call keeps the whole answer as text after a second one', async () => {
  const answer = `<tool_call>\n{\n</tool_call>\n${CALL} and more text`;
  for (const size of SIZES) {
    const { result, released } = await generate(answer, size);
    assert.equal(released, answer);
    assert.equal(result.text, answer);
    assert.equal(result.uncounted, undefined);
  }
});

void test('the splitter releases the same text however it is split', () => {
  for (const [raw, text] of [
    ['a <b\n<tool c\n\nd\n', 'a <b\n<tool c\n\nd\n'],
    [`one\n\n${CALL}`, 'one\n'],
    [`<tool\n<tool_call>`, '<tool'],
  ] as const)
    for (const size of SIZES) {
      const splitter = createToolStreamSplitter();
      const released = split(raw, size).map((part) => splitter.push(part));
      const held = splitter.held();
      assert.equal(released.join('') + held, raw);
      assert.equal(splitter.raw(), raw);
      if (raw !== text) assert.equal(released.join(''), text);
    }
});
