import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';

import { limitedText, parseJson, record } from '@gyblos/gateway/contract';
import { StreamMeter } from '@gyblos/gateway/usage';
import { AGENT_CHAT, ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';

import {
  benchmarkMessages,
  launch,
  modelId,
  qwenBase,
} from './channel-qwen-engine';

const context = 512;
const outputLimit = 8;
const invalid = () => Error('Invalid scale engine stream');

function count(value: unknown, min: number, max: number) {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  )
    throw invalid();
  return value;
}

function tokens(usage: unknown) {
  if (!record(usage)) throw invalid();
  const input = count(usage.prompt_tokens, 1, context);
  const output = count(usage.completion_tokens, 1, outputLimit);
  const details = usage.prompt_tokens_details;
  if (usage.total_tokens !== undefined && usage.total_tokens !== input + output)
    throw invalid();
  if (details !== undefined && !record(details)) throw invalid();
  const cached =
    details?.cached_tokens === undefined
      ? null
      : count(details.cached_tokens, 0, input);
  return { input, output, cached };
}

type Observation = ReturnType<typeof tokens> & { first: string; text: string };

class Completion {
  first = '';
  private text = '';
  private finished = false;
  private done = false;
  private counts?: ReturnType<typeof tokens>;
  private id?: string;

  frame(text: string) {
    if (this.done) throw invalid();
    if (text === AGENT_CHAT.STREAM_DONE) {
      if (!this.counts) throw invalid();
      this.done = true;
      return;
    }
    const data = parseJson(text);
    if (
      !record(data) ||
      data.error != null ||
      !Array.isArray(data.choices) ||
      data.choices.length > 1 ||
      this.counts ||
      (data.model !== undefined && data.model !== modelId)
    )
      throw invalid();
    if (data.id !== undefined) {
      if (
        typeof data.id !== 'string' ||
        (this.id !== undefined && data.id !== this.id)
      )
        throw invalid();
      this.id = data.id;
    }
    const hadContent = this.first !== '';
    if (data.choices.length) {
      const choice: unknown = data.choices[0];
      if (
        this.finished ||
        !record(choice) ||
        !record(choice.delta) ||
        (choice.index !== undefined && choice.index !== 0)
      )
        throw invalid();
      const { content } = choice.delta;
      if (content != null && typeof content !== 'string') throw invalid();
      if (content) {
        this.first ||= content;
        this.text += content;
      }
      if (choice.finish_reason != null) {
        if (
          !this.first ||
          (choice.finish_reason !== ENGINE_DONE_REASONS.STOP &&
            choice.finish_reason !== ENGINE_DONE_REASONS.LENGTH)
        )
          throw invalid();
        this.finished = true;
      }
    } else if (data.usage == null) throw invalid();
    if (data.usage != null) {
      if (!hadContent || !this.finished) throw invalid();
      this.counts = tokens(data.usage);
    }
  }
  observation(): Observation {
    if (!this.done || !this.counts) throw invalid();
    return { ...this.counts, first: this.first, text: this.text };
  }
}

export class ScaleDelivery {
  private readonly decoder = new TextDecoder('utf-8', { fatal: true });
  private readonly meter = new StreamMeter();
  private finished = false;
  private pending = '';
  private text = '';
  get prefix() {
    if (this.finished || this.meter.done) throw invalid();
    return this.text;
  }
  add(bytes: Uint8Array) {
    const events = (
      this.pending + this.decoder.decode(bytes, { stream: true })
    ).split(/\r?\n\r?\n/);
    this.pending = events.pop() ?? '';
    for (const event of events) {
      if (
        this.meter.done ||
        /gyblos_payment|batchId|cumulativeAtomic/.test(event)
      )
        throw invalid();
      this.meter.add(event + '\n\n', (frame) => {
        if (!Array.isArray(frame.choices) || frame.choices.length === 0)
          return frame;
        const choice: unknown = frame.choices[0];
        if (
          this.finished ||
          frame.choices.length !== 1 ||
          !record(choice) ||
          !record(choice.delta)
        )
          throw invalid();
        const { content } = choice.delta;
        if (content != null && typeof content !== 'string') throw invalid();
        if (content) this.text += content;
        if (choice.finish_reason != null) {
          if (
            choice.finish_reason !== ENGINE_DONE_REASONS.STOP &&
            choice.finish_reason !== ENGINE_DONE_REASONS.LENGTH
          )
            throw invalid();
          this.finished = true;
        }
        return frame;
      });
      if (this.meter.failed) throw invalid();
    }
  }
  verify(expected: string | undefined) {
    this.decoder.decode();
    if (
      !this.finished ||
      !this.meter.done ||
      this.pending ||
      !this.text ||
      this.text !== expected
    )
      throw invalid();
  }
}

async function released(
  release: Promise<void>,
  timeoutMs: number,
  signal: AbortSignal,
) {
  const stop = new AbortController();
  try {
    await Promise.race([
      release,
      delay(timeoutMs, undefined, {
        signal: AbortSignal.any([signal, stop.signal]),
      }).then(() => {
        throw invalid();
      }),
    ]);
    signal.throwIfAborted();
  } finally {
    stop.abort();
  }
}

interface Run {
  id: string;
  first: Map<string, string>;
  observations: Map<string, Observation>;
  release: Promise<void>;
  timeoutMs: number;
  signal: AbortSignal;
  stop: AbortController;
}

function stream(body: ReadableStream<Uint8Array>, run: Run) {
  const reader = body.getReader();
  const cancel = () => reader.cancel().catch(() => {});
  return new ReadableStream<Uint8Array>({
    async start(out) {
      const decoder = new TextDecoder('utf-8', {
        fatal: true,
        ignoreBOM: true,
      });
      const encoder = new TextEncoder();
      const completion = new Completion();
      let remaining = 65536;
      let buffer = '';
      let raw = '';
      const abort = () => {
        void cancel();
      };
      run.signal.addEventListener('abort', abort, { once: true });
      try {
        run.signal.throwIfAborted();
        for (;;) {
          const part = await reader.read();
          run.signal.throwIfAborted();
          if (part.done) break;
          remaining -= part.value.byteLength;
          if (remaining < 0) throw invalid();
          buffer += decoder.decode(part.value, { stream: true });
          for (;;) {
            const end = /\r?\n\r?\n/.exec(buffer);
            if (!end) break;
            const size = end.index + end[0].length;
            const frame = buffer.slice(0, end.index);
            raw += buffer.slice(0, size);
            buffer = buffer.slice(size);
            if (!frame || (frame.startsWith(':') && !frame.includes('\n')))
              continue;
            if (!frame.startsWith('data:') || frame.includes('\n'))
              throw invalid();
            completion.frame(frame.slice(5).trim());
            if (completion.first && !run.first.has(run.id)) {
              run.first.set(run.id, completion.first);
              out.enqueue(encoder.encode(raw));
              raw = '';
              await released(run.release, run.timeoutMs, run.signal);
            }
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) throw invalid();
        run.observations.set(run.id, completion.observation());
        out.enqueue(encoder.encode(raw + buffer));
        out.close();
      } catch {
        await cancel();
        out.error(invalid());
      } finally {
        run.signal.removeEventListener('abort', abort);
        reader.releaseLock();
      }
    },
    cancel() {
      run.stop.abort();
    },
  });
}

export function scaleSource(
  transport: (request: Request) => Promise<Response>,
  timeoutMs: number,
  testSignal?: AbortSignal,
) {
  const first = new Map<string, string>();
  const observations = new Map<string, Observation>();
  const ids = new Set<string>();
  async function send(request: Request, release: Promise<void>) {
    const id = request.headers.get('x-request-id');
    if (!id || ids.has(id) || request.method !== 'POST') throw invalid();
    ids.add(id);
    const stop = new AbortController();
    const signal = AbortSignal.any([
      request.signal,
      stop.signal,
      ...(testSignal ? [testSignal] : []),
    ]);
    try {
      signal.throwIfAborted();
      const body = await limitedText(request, 8192);
      const data = parseJson(body);
      if (
        !record(data) ||
        data.model !== modelId ||
        data.stream !== true ||
        data.max_tokens !== outputLimit ||
        !isDeepStrictEqual(data.messages, benchmarkMessages) ||
        !record(data.stream_options) ||
        data.stream_options.include_usage !== true
      )
        throw invalid();
      const response = await transport(
        new Request(qwenBase(false) + '/v1/chat/completions', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          redirect: 'error',
          body,
          signal,
        }),
      );
      const mime = response.headers
        .get('content-type')
        ?.split(';')[0]
        ?.trim()
        .toLowerCase();
      if (
        response.status !== 200 ||
        response.redirected ||
        !response.body ||
        mime !== 'text/event-stream'
      ) {
        await response.body?.cancel().catch(() => {});
        throw invalid();
      }
      return new Response(
        stream(response.body, {
          id,
          first,
          observations,
          release,
          timeoutMs,
          signal,
          stop,
        }),
        {
          headers: { 'content-type': mime },
        },
      );
    } catch {
      stop.abort();
      throw invalid();
    }
  }
  return { send, first, observations };
}

export async function scaleEngine(t: TestContext, timeoutMs: number) {
  await launch(t, false, { slots: 8, context, timeoutMs });
  return scaleSource(fetch, Math.min(timeoutMs, 30000), t.signal);
}
