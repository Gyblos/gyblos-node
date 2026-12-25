import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import type { ToolDefinition } from '@gyblos/protocol/tools';

export const ONE = { parallel_tool_calls: false } as const;
export const TOOLS: ToolDefinition[] = [
  { name: 'get_time', parameters: '{"type":"object"}' },
];
export const UTC = '{"zone":"UTC"}';
export const LIMA = '{"zone":"America/Lima"}';
export const INTRO = 'Looking at two clocks.';
export const FIRST_CALL = { id: 'a', name: 'get_time', arguments: UTC };

export const sse = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
export const chunk = (delta: unknown, finish: string | null = null) =>
  sse({ choices: [{ index: 0, delta, finish_reason: finish }] });
export const openAiCall = (index: number, id: string, text = '') =>
  chunk({
    tool_calls: [
      { index, id, function: { name: 'get_time', arguments: text } },
    ],
  });
export const openAiArguments = (index: number, text: string) =>
  chunk({ tool_calls: [{ index, function: { arguments: text } }] });
export const openAiEnd = (completion_tokens = 90) => [
  chunk({}, 'tool_calls'),
  sse({ choices: [], usage: { prompt_tokens: 40, completion_tokens } }),
  'data: [DONE]\n\n',
];

export function streamed(events: readonly string[]) {
  const stream = { read: 0, cancelled: false };
  const encoder = new TextEncoder();
  const respond = () =>
    new Response(
      new ReadableStream(
        {
          pull(controller) {
            const event = events[stream.read];
            if (event === undefined) return controller.close();
            stream.read++;
            controller.enqueue(encoder.encode(event));
          },
          cancel() {
            stream.cancelled = true;
          },
        },
        { highWaterMark: 0 },
      ),
    );
  return { stream, respond };
}

const counting = (event: string, completion_tokens?: number) =>
  completion_tokens === undefined
    ? event
    : sse({
        ...JSON.parse(event.slice('data: '.length)),
        usage: { prompt_tokens: 40, completion_tokens },
      });

export function twoCallEngine(
  text = INTRO,
  second = LIMA,
  [spoken, first, both]: readonly number[] = [],
) {
  const { stream, respond } = streamed([
    ...(text ? [counting(chunk({ content: text }), spoken)] : []),
    counting(openAiCall(0, 'a', UTC), first),
    counting(openAiCall(1, 'b'), both),
    openAiArguments(1, second),
    ...openAiEnd(),
  ]);
  const engine = createOpenAiEngine(
    {
      base: 'http://127.0.0.1:9/v1',
      model: 'm',
      contextTokens: 8192,
      recountable: false,
    },
    async () => respond(),
  );
  return { engine, stream };
}
