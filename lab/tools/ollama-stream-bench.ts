import { ROUTES } from '@gyblos/config';
import { createOllama } from '@gyblos/engine-ollama';
import { MODEL } from '@gyblos/engine-ollama/constants';

const FRAGMENT_CHARACTERS = 4;
const SHORT = 8_192;
const MEDIUM = 32_768;
const LONG = 131_072;
const SIZES = [SHORT, MEDIUM, LONG];
const RUNS = 5;
const tools = [{ name: 'write_file', parameters: '{"type":"object"}' }];
const open = '<tool_call>\n{"name": "write_file", "arguments": {"content": "';
const close = '"}}\n</tool_call>';

const answers: Record<string, (size: number) => string> = {
  'one long tool call': (size) =>
    `${open}${'x'.repeat(size - open.length - close.length)}${close}`,
  'long text, no call': (size) => 'x'.repeat(size),
  'malformed call, then another': (size) =>
    `<tool_call>\n{\n</tool_call>\n<tool_call>${'x'.repeat(size)}`.slice(
      0,
      size,
    ),
};

function frames(answer: string): Uint8Array[] {
  const lines: Uint8Array[] = [];
  const encoder = new TextEncoder();
  const frame = (fields: Record<string, unknown>) =>
    encoder.encode(`${JSON.stringify({ model: MODEL.name, ...fields })}\n`);
  for (let at = 0; at < answer.length; at += FRAGMENT_CHARACTERS)
    lines.push(
      frame({
        response: answer.slice(at, at + FRAGMENT_CHARACTERS),
        done: false,
      }),
    );
  lines.push(
    frame({
      response: '',
      done: true,
      done_reason: 'stop',
      prompt_eval_count: 1,
      eval_count: 1,
      total_duration: 1,
      load_duration: 0,
      prompt_eval_duration: 0,
      eval_duration: 1,
    }),
  );
  return lines;
}

async function milliseconds(lines: Uint8Array[]): Promise<number> {
  const engine = createOllama('http://127.0.0.1:11434', async (url) => {
    if (String(url).endsWith(ROUTES.ollamaTags))
      return Response.json({
        models: [{ name: MODEL.name, digest: MODEL.digest }],
      });
    let next = 0;
    return new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          const line = lines[next++];
          if (line) controller.enqueue(line);
          else controller.close();
        },
      }),
    );
  });
  const started = performance.now();
  await engine.generate({
    messages: [{ role: 'user', content: 'Write the file.' }],
    tools,
    options: { parallel_tool_calls: false },
    maxTokens: 1,
  });
  return performance.now() - started;
}

console.log('| Answer | Characters | Fragments | Median ms |');
console.log('| --- | ---: | ---: | ---: |');
for (const [name, answer] of Object.entries(answers))
  for (const size of SIZES) {
    const lines = frames(answer(size));
    await milliseconds(lines);
    const times: number[] = [];
    for (let run = 0; run < RUNS; run++) times.push(await milliseconds(lines));
    times.sort((left, right) => left - right);
    console.log(
      `| ${name} | ${size} | ${lines.length - 1} | ${times[Math.floor(RUNS / 2)]!.toFixed(1)} |`,
    );
  }
