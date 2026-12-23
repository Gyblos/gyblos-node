import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

import { LOCALHOST } from '@gyblos/config';

import type { SeenRequest } from '../fake-openai';
import { LOAD } from './constants';
import { engineLineReader, type EngineCall } from './engine-stream';

const PATHS: readonly string[] = LOAD.generationPaths;

async function bodyOf(request: IncomingMessage) {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part as Buffer);
  return Buffer.concat(parts).toString('utf8');
}

export async function startEngineTap(upstream: string, basePath: string) {
  const seen: SeenRequest[] = [];
  const calls: EngineCall[] = [];
  const now = () => performance.now();
  let active = 0;
  let peak = 0;

  const open = (body: string): EngineCall => {
    active++;
    peak = Math.max(peak, active);
    const call: EngineCall = {
      tag: LOAD.tag.exec(body)?.[0] ?? null,
      status: null,
      startedMs: now(),
      firstTextMs: null,
      endedMs: null,
      activeAtStart: active,
      text: '',
      finish: null,
      inputTokens: null,
      outputTokens: null,
      readTokensPerSecond: null,
      cut: false,
    };
    calls.push(call);
    return call;
  };

  async function forward(request: IncomingMessage, response: ServerResponse) {
    const body = await bodyOf(request);
    const url = request.url ?? '/';
    seen.push({
      method: request.method ?? '',
      url,
      authorization: undefined,
      body,
    });
    const call = PATHS.includes(url) ? open(body) : undefined;
    const cancel = new AbortController();
    response.on('close', () => cancel.abort());
    try {
      const reply = await fetch(new URL(url, upstream), {
        method: request.method,
        headers: { 'content-type': 'application/json' },
        ...(body ? { body } : {}),
        signal: cancel.signal,
      });
      if (call) call.status = reply.status;
      response.writeHead(reply.status, {
        'content-type': reply.headers.get('content-type') ?? 'text/plain',
      });
      const read = call && engineLineReader(call, now);
      for await (const part of reply.body ?? []) {
        read?.(part);
        response.write(part);
      }
      response.end();
    } catch {
      if (call) call.cut = call.finish === null;
      response.destroy();
    } finally {
      if (call) {
        call.endedMs = now();
        active--;
      }
    }
  }

  const server = createServer((request, response) => {
    void forward(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, LOCALHOST, resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://${LOCALHOST}:${port}${basePath}`,
    seen,
    calls,
    peak: () => peak,
    resetPeak: () => {
      peak = active;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
export type EngineTap = Awaited<ReturnType<typeof startEngineTap>>;
