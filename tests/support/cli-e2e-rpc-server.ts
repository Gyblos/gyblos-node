import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

import { LOCALHOST } from '@gyblos/config';

const MAX_BODY_BYTES = 1_048_576;

type JsonRpcParams = readonly unknown[];

interface JsonRpcRequest {
  id: unknown;
  method: string;
  params: JsonRpcParams;
}

export class RpcFailure extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

function parseRequest(value: unknown): JsonRpcRequest {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('method' in value) ||
    typeof value.method !== 'string'
  )
    throw new RpcFailure(-32600, 'Invalid request');
  const params = 'params' in value ? value.params : [];
  return {
    id: 'id' in value ? value.id : null,
    method: value.method,
    params: Array.isArray(params) ? params : [],
  };
}

export function option(params: JsonRpcParams, index: number) {
  const value = params[index];
  return typeof value === 'object' && value !== null
    ? new Map(Object.entries(value))
    : new Map<string, unknown>();
}

export function text(value: unknown) {
  assert.equal(typeof value, 'string');
  return String(value);
}

function json(value: unknown) {
  return JSON.stringify(value, (_key, item: unknown) =>
    typeof item === 'bigint' ? Number(item) : item,
  );
}

export type CliE2eRpcMethods = Record<
  string,
  (params: JsonRpcParams) => Promise<unknown> | unknown
>;

export interface CliE2eCall {
  method: string;
  path: string;
  from: number;
  to: number;
}

const methodOf = (value: unknown) =>
  typeof value === 'object' && value !== null && 'method' in value
    ? String(value.method)
    : 'unknown';

export function cliE2eRpcServer(methods: CliE2eRpcMethods, errors: string[]) {
  const calls = new Map<string, number>();
  const log: CliE2eCall[] = [];
  let replyMs = 0;
  const handle = async (value: unknown) => {
    let id: unknown = null;
    try {
      const request = parseRequest(value);
      id = request.id;
      calls.set(request.method, (calls.get(request.method) ?? 0) + 1);
      const method = methods[request.method];
      if (!method) throw new RpcFailure(-32601, 'Method not found');
      return {
        jsonrpc: '2.0',
        id,
        result: await method(request.params),
      };
    } catch (error) {
      errors.push(
        (error instanceof Error ? error.message : 'failed').slice(0, 300),
      );
      return {
        jsonrpc: '2.0',
        id,
        error:
          error instanceof RpcFailure
            ? { code: error.code, message: error.message }
            : { code: -32603, message: 'Internal error' },
      };
    }
  };
  const listen = async () => {
    const server = createServer((incoming, outgoing) => {
      void (async () => {
        let size = 0;
        const parts: Buffer[] = [];
        for await (const part of incoming) {
          assert.ok(Buffer.isBuffer(part));
          size += part.length;
          if (size > MAX_BODY_BYTES) throw new Error('RPC body too large');
          parts.push(part);
        }
        const body: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'));
        const requests: unknown[] = Array.isArray(body) ? body : [body];
        const from = Date.now();
        if (replyMs > 0) await delay(replyMs);
        const replies = await Promise.all(requests.map(handle));
        for (const request of requests)
          log.push({
            method: methodOf(request),
            path: incoming.url ?? '/',
            from,
            to: Date.now(),
          });
        outgoing.writeHead(200, { 'content-type': 'application/json' });
        outgoing.end(json(Array.isArray(body) ? replies : replies[0]));
      })().catch(() => {
        if (!outgoing.headersSent) outgoing.writeHead(400);
        outgoing.end();
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, LOCALHOST, resolve);
    });
    const location = server.address();
    assert.ok(location && typeof location !== 'string');
    return { server, url: `http://${LOCALHOST}:${location.port}` };
  };
  return {
    listen,
    calls: () => new Map(calls),
    log: () => [...log],
    replyAfter: (ms: number) => (replyMs = ms),
  };
}
