import { ERRORS, FUNDING, LIMITS, PROVIDERS, SSE, STATUS } from '../constants';
import { limitedText, parseJson, record, selectModel } from '../contract';
import { usage, type Counts } from '../usage';
import { LANGUAGES, type Language } from './constants';
import { ServiceError, type Catalog, type Day } from './data';

export function chatControls({
  available,
  busy,
  draft,
  error,
  messageCount,
}: {
  available: boolean;
  busy: boolean;
  draft: string;
  error: string;
  messageCount: number;
}) {
  const canReset = !!(messageCount || draft || error);
  return {
    canReset,
    canSend: available && !busy,
    showComposer: available || busy || canReset,
  };
}

export function calendar(now: number, records: Day[], length: number) {
  const latest = now - (now % LIMITS.day);
  const days = new Map(records.map((row) => [row.day, row]));
  return Array.from({ length }, (_, index) => {
    const day = latest - (length - index - 1) * LIMITS.day;
    return (
      days.get(day) ?? {
        day,
        total: 0,
        success: 0,
        input: 0,
        output: 0,
        metered: 0,
        latency: null,
        ttft: null,
      }
    );
  });
}
export function measures(days: Day[]) {
  const sum = (key: keyof Day) =>
    days.reduce((count, row) => count + (row[key] ?? 0), 0);
  const input = sum('input');
  const output = sum('output');
  const metered = sum('metered');
  const total = sum('total');
  return {
    total,
    success: sum('success'),
    input,
    output,
    metered,
    tokens: total && !metered ? null : input + output,
  };
}
export function firstRequest(origin: string, models?: Catalog['data']) {
  const model = models?.find(
    (row) => row.owned_by === PROVIDERS.GYBLOS && row.funding === FUNDING.FREE,
  )?.id;
  return model
    ? example(origin, model)
    : 'curl ' +
        origin +
        '/v1/models -H "Authorization: Bearer $GYBLOS_API_KEY"';
}
export function example(
  origin: string,
  id: string,
  language: Language = LANGUAGES.SHELL,
) {
  selectModel(id);
  const url = new URL(origin);
  if (
    url.origin !== origin ||
    url.protocol !== 'https:' ||
    !/^[A-Za-z0-9.-]+$/.test(url.hostname)
  )
    throw Error(ERRORS.BAD);
  const model = JSON.stringify(id);
  const base = JSON.stringify(origin + '/v1');
  if (language === LANGUAGES.PYTHON)
    return [
      'import os',
      'from openai import OpenAI',
      '',
      'client = OpenAI(',
      '    base_url=' + base + ',',
      '    api_key=os.environ["GYBLOS_API_KEY"],',
      '    max_retries=0,',
      ')',
      'reply = client.chat.completions.create(',
      '    model=' + model + ',',
      '    messages=[{"role": "user", "content": "Hello!"}],',
      ')',
      'print(reply.choices[0].message.content)',
    ].join('\n');
  if (language === LANGUAGES.TYPESCRIPT)
    return [
      'import OpenAI from "openai";',
      '',
      'const client = new OpenAI({',
      '  baseURL: ' + base + ',',
      '  apiKey: process.env.GYBLOS_API_KEY,',
      '  maxRetries: 0,',
      '});',
      'const reply = await client.chat.completions.create({',
      '  model: ' + model + ',',
      '  messages: [{role: "user", content: "Hello!"}],',
      '});',
      'console.log(reply.choices[0]?.message.content);',
    ].join('\n');
  const body = [
    '{',
    '    "model": ' + model + ',',
    '    "messages": [{"role":"user","content":"Hello!"}]',
    '  }',
  ].join('\n');
  return [
    'curl ' + origin + '/v1/chat/completions',
    '  -H "Authorization: Bearer $GYBLOS_API_KEY"',
    '  -H "Content-Type: application/json"',
    "  -d '" + body + "'",
  ].join(' \\\n');
}
function interrupted(): never {
  throw new ServiceError(STATUS.PROVIDER, ERRORS.UPSTREAM);
}
function accept(frame: unknown, append: (delta: string) => void) {
  if (!record(frame) || frame.error) return interrupted();
  const choice: unknown = Array.isArray(frame.choices)
    ? frame.choices[0]
    : undefined;
  const part = record(choice) ? (choice.delta ?? choice.message) : undefined;
  if (record(part) && typeof part.content === 'string') append(part.content);
  return usage(frame);
}
export async function readChat(
  response: Response,
  append: (delta: string) => void,
) {
  if (!response.headers.get('content-type')?.startsWith(SSE))
    return accept(
      parseJson(await limitedText(response, LIMITS.answer)),
      append,
    );
  const reader = response.body?.getReader();
  if (!reader) return interrupted();
  const decoder = new TextDecoder();
  let pending = '';
  let counts: Counts | null = null;
  let ended = false;
  try {
    while (true) {
      const chunk = await reader.read();
      pending += decoder.decode(chunk.value, { stream: !chunk.done });
      const lines = pending.split('\n');
      pending = chunk.done ? '' : (lines.pop() ?? '');
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice('data:'.length).trim();
        if (data === '[DONE]') {
          ended = true;
          continue;
        }
        if (data) counts = accept(parseJson(data), append) ?? counts;
      }
      if (chunk.done) break;
    }
    if (!ended) return interrupted();
    return counts;
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}
