import { randomBytes } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

import { LOCALHOST } from '@gyblos/config';
import type { PartialToolCall } from '@gyblos/core/engine-tools';
import { OPENAI_LOCAL_READINESS } from '@gyblos/engine-openai/constants';
import type { ChatTokenizer } from '@gyblos/protocol/engine';

import { contractCompletion, listing } from '../../fake-openai';
import {
  isCompaction,
  lastText,
  taskOf,
  type EngineCall,
  type Message,
} from '../engine';
import {
  REAL_RUN,
  REAL_STOPS,
  type RealModel,
  type RealStop,
} from './constants';
import type { MoneyLedger } from './ledger';
import {
  recountInput,
  recountOutput,
  type SentCall,
  type SentChat,
} from './recount';

interface Usage {
  readonly prompt_tokens: number;
  readonly completion_tokens: number;
  readonly cost?: number;
}
interface Chat extends SentChat {
  readonly messages: readonly (Message & SentChat['messages'][number])[];
  readonly max_tokens: number;
  readonly response_format?: unknown;
}
interface Chunk {
  readonly usage?: Usage | null;
  readonly error?: unknown;
  readonly choices?: readonly {
    readonly finish_reason?: string | null;
    readonly delta?: {
      readonly content?: string | null;
      readonly tool_calls?: readonly {
        readonly index?: number;
        readonly id?: string;
        readonly function?: Partial<SentCall['function']>;
      }[];
    };
  }[];
}
export interface RealCall extends EngineCall {
  usd?: number;
  status?: number;
  failed?: true;
  hungUp?: true;
  tools?: number;
}
export interface RealProviderOptions {
  readonly model: RealModel;
  readonly key: string;
  readonly ledger: MoneyLedger;
  readonly request: typeof fetch;
  readonly oneTool?: boolean;
  readonly meter?: ChatTokenizer;
}

const MILLION = 1_000_000;
const usdOf = (
  model: RealModel,
  input: number,
  output: number,
  margin: number = 1,
) =>
  ((input * model.usdPerMillion.input + output * model.usdPerMillion.output) *
    margin) /
  MILLION;

function chunks(onChunk: (chunk: Chunk) => void) {
  const decoder = new TextDecoder();
  let rest = '';
  return (part: Uint8Array) => {
    const lines = (rest + decoder.decode(part, { stream: true })).split('\n');
    rest = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith('data: {')) continue;
      try {
        onChunk(JSON.parse(line.slice('data: '.length)));
      } catch {
        continue;
      }
    }
  };
}

export async function realProvider({
  model,
  key,
  ledger,
  request,
  oneTool = false,
  meter,
}: RealProviderOptions) {
  const token = randomBytes(32).toString('hex');
  const calls: RealCall[] = [];
  const stopping = new AbortController();
  let stopped: RealStop | undefined;
  const stop = (reason: RealStop) => {
    stopped ??= reason;
    stopping.abort();
  };
  const refuse = (response: ServerResponse, status: number) =>
    response
      .writeHead(status, { 'content-type': 'application/json' })
      .end(JSON.stringify({ error: { message: 'refused', code: status } }));

  async function answer(response: ServerResponse, body: string) {
    const chat: Chat = JSON.parse(body);
    if (
      lastText(chat.messages) === JSON.stringify(OPENAI_LOCAL_READINESS.prompt)
    ) {
      contractCompletion('ok')(response);
      return;
    }
    if (calls.length >= REAL_RUN.calls) stop(REAL_STOPS.CALLS);
    const bytes = Buffer.byteLength(body);
    const held = usdOf(model, bytes, chat.max_tokens, REAL_RUN.priceMargin);
    if (!stopped && !ledger.hold(held)) stop(REAL_STOPS.MONEY);
    if (stopped) {
      refuse(response, 402);
      return;
    }
    const messages = JSON.stringify(chat.messages);
    const row: RealCall = {
      task: taskOf(messages) ?? 'unknown',
      step: calls.length + 1,
      compaction: isCompaction(chat.messages),
      toolResults: chat.messages.filter(({ role }) => role === 'tool').length,
      input: 0,
      output: 0,
      cut: false,
      paid: { least: [0, 0], most: [bytes, chat.max_tokens] },
      startedAt: performance.now(),
    };
    calls.push(row);
    const leaving = new AbortController();
    response.once('close', () => {
      row.endedAt ??= performance.now();
      if (!response.writableEnded) leaving.abort();
    });
    let usage: Usage | undefined;
    let text = '';
    const written: PartialToolCall[] = [];
    let paid = held;
    try {
      const upstream = await request(`${REAL_RUN.upstream}/chat/completions`, {
        method: 'POST',
        redirect: 'error',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
          accept: 'text/event-stream',
        },
        body: JSON.stringify({
          ...chat,
          model: model.upstream,
          reasoning: { enabled: false },
          provider: {
            ...(chat.response_format !== undefined && {
              require_parameters: true,
            }),
            max_price: {
              prompt: model.usdPerMillion.input * REAL_RUN.priceMargin,
              completion: model.usdPerMillion.output * REAL_RUN.priceMargin,
            },
          },
        }),
        signal: leaving.signal,
      });
      row.status = upstream.status;
      if (!upstream.ok || !upstream.body) {
        await upstream.body?.cancel().catch(() => undefined);
        paid = 0;
        row.failed = true;
        row.paid = { least: [0, 0], most: [0, 0] };
        if ([401, 402, 403].includes(upstream.status))
          stop(REAL_STOPS.PROVIDER);
        refuse(response, upstream.status);
        return;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const read = chunks((chunk) => {
        if (chunk.usage) ({ usage } = chunk);
        if (chunk.error) row.failed = true;
        const [choice] = chunk.choices ?? [];
        text += choice?.delta?.content ?? '';
        for (const part of choice?.delta?.tool_calls ?? []) {
          const { index = 0, id = '', function: called } = part;
          row.tools = Math.max(row.tools ?? 0, index + 1);
          const call = (written[index] ??= { id: '', name: '', arguments: '' });
          call.id += id;
          call.name += called?.name ?? '';
          call.arguments += called?.arguments ?? '';
        }
        if (choice?.finish_reason === 'length') row.cut = true;
      });
      for await (const part of upstream.body) {
        read(part);
        response.write(part);
      }
      response.end();
    } catch {
      if (!leaving.signal.aborted) row.failed = true;
      else if (!usage) row.hungUp = true;
      response.destroy();
    } finally {
      row.endedAt ??= performance.now();
      if (usage) {
        const { prompt_tokens: input, completion_tokens: output } = usage;
        const { tools = 0 } = row;
        const partial = (row.cut && tools > 0) || (oneTool && tools > 1);
        row.input = input;
        row.output = output;
        const leastPartial = meter ? 0 : 1;
        const paidInput = meter ? recountInput(meter, chat) : input;
        const paidOutput =
          meter && !partial ? recountOutput(meter, text, written) : output;
        row.paid = {
          least: [paidInput, partial ? leastPartial : paidOutput],
          most: [paidInput, paidOutput],
        };
        paid =
          typeof usage.cost === 'number' && usage.cost >= 0
            ? usage.cost
            : usdOf(model, input, output, REAL_RUN.priceMargin);
      }
      row.usd = paid;
      ledger.settle(held, paid);
    }
  }

  const sockets = new Set<Socket>();
  const server = createServer(
    (incoming: IncomingMessage, response: ServerResponse) => {
      let body = '';
      incoming.setEncoding('utf8');
      incoming.on('data', (part: string) => (body += part));
      incoming.on('end', () => {
        if (incoming.headers.authorization !== `Bearer ${token}`)
          refuse(response, 401);
        else if (incoming.url === '/v1/models') listing()(response);
        else if (incoming.url === '/v1/chat/completions')
          void answer(response, body).catch(() => response.destroy());
        else refuse(response, 404);
      });
    },
  );
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, LOCALHOST, resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://${LOCALHOST}:${port}/v1`,
    seen: [],
    token,
    calls,
    stopping: stopping.signal,
    stopped: () => stopped,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
export type RealProvider = Awaited<ReturnType<typeof realProvider>>;
