import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import { LOCALHOST } from '@gyblos/config';
import { FINALIZED_COMMITMENT } from '@gyblos/config/network';

import { cliE2eRpcConditions, type CliE2eSide } from './cli-e2e-rpc-faults';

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
    readonly data?: unknown,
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

export function cliE2eRpcServer(methods: CliE2eRpcMethods, errors: string[]) {
  const calls = new Map<string, number>();
  const rpc = cliE2eRpcConditions();
  const methodOf = (value: unknown) => {
    try {
      return parseRequest(value).method;
    } catch {
      return '';
    }
  };
  const older = (params: JsonRpcParams) =>
    params.map((param) =>
      typeof param === 'object' && param !== null && 'commitment' in param
        ? { ...param, commitment: FINALIZED_COMMITMENT }
        : param,
    );
  const handle = async (value: unknown, stale: boolean) => {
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
        result: await method(stale ? older(request.params) : request.params),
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
            ? { code: error.code, message: error.message, data: error.data }
            : { code: -32603, message: 'Internal error' },
      };
    }
  };
  const listen = async (side: CliE2eSide) => {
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
        await rpc.reply(
          outgoing,
          side,
          requests.map(methodOf),
          async (stale) => {
            const replies = await Promise.all(
              requests.map((request) => handle(request, stale)),
            );
            return json(Array.isArray(body) ? replies : replies[0]);
          },
        );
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
    replyAfter: rpc.replyAfter,
    failing: rpc.failing,
    failed: rpc.failed,
  };
}
