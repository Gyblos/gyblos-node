import { createHash, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';

import { LOCALHOST } from '@gyblos/config';
import { acceptLoopbackHost } from '@gyblos/runtime/loopback-host';

import {
  ERRORS,
  JSON_TYPE,
  LIMITS,
  STATUS,
  TOKEN_PREFIX,
  type Failure,
} from '../constants';
import { parseJson, record } from '../contract';
import {
  checkToken,
  contentType,
  MAX_PORT,
  merchantPath,
  REQUEST_BYTES,
  type MerchantPath,
} from './transport-constants';
import { boundedReply } from './transport-stream';

interface Listener {
  port: number;
  token: string;
  onFailure?: () => void | Promise<void>;
}
type MerchantHandler = (request: Request) => Promise<Response>;
function digest(value: string) {
  return createHash('sha256').update(value).digest();
}
function deny(out: ServerResponse, status: number, code: Failure) {
  out.shouldKeepAlive = false;
  out.writeHead(status, {
    'content-type': JSON_TYPE,
    'cache-control': 'no-store',
    'x-should-retry': 'false',
  });
  out.end(JSON.stringify({ error: { code } }));
}
function admit(input: IncomingMessage, out: ServerResponse, expected: Buffer) {
  if (!acceptLoopbackHost(input, out)) return;
  if (input.method !== 'POST' || !merchantPath(input.url))
    return deny(out, STATUS.MISSING, ERRORS.MISSING);
  const values = input.headersDistinct.authorization;
  if (
    values?.length !== 1 ||
    !timingSafeEqual(digest(values[0] ?? ''), expected)
  )
    return deny(out, STATUS.AUTH, ERRORS.AUTH);
  if (
    input.headersDistinct['content-type']?.length !== 1 ||
    contentType(input.headers['content-type']) !== JSON_TYPE ||
    input.headers['content-encoding'] !== undefined
  )
    return deny(out, STATUS.UNSUPPORTED, ERRORS.BAD);
  if (Number(input.headers['content-length']) > REQUEST_BYTES)
    return deny(out, STATUS.SIZE, ERRORS.TOO_LARGE);
  if (input.headers.expect) out.writeContinue();
  return input.url;
}
async function readRequest(
  input: IncomingMessage,
  out: ServerResponse,
  path: MerchantPath,
  signal: AbortSignal,
) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of input.iterator({ destroyOnReturn: false })) {
    signal.throwIfAborted();
    size += chunk.length;
    if (size > REQUEST_BYTES) return deny(out, STATUS.SIZE, ERRORS.TOO_LARGE);
    chunks.push(chunk);
  }
  signal.throwIfAborted();
  let body: string;
  try {
    body = new TextDecoder('utf8', { fatal: true }).decode(
      Buffer.concat(chunks),
    );
  } catch {
    return deny(out, STATUS.BAD, ERRORS.BAD);
  }
  if (!record(parseJson(body))) return deny(out, STATUS.BAD, ERRORS.BAD);
  return new Request(
    'http://' + LOCALHOST + ':' + input.socket.localPort + path,
    {
      method: 'POST',
      headers: { 'content-type': JSON_TYPE },
      body,
      signal,
    },
  );
}
async function relay(
  out: ServerResponse,
  response: Response,
  signal: AbortSignal,
) {
  const reader = response.body?.getReader();
  if (!reader) throw Error(ERRORS.UPSTREAM);
  try {
    out.writeHead(response.status, {
      'content-type': response.headers.get('content-type') ?? JSON_TYPE,
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
    });
    out.flushHeaders();
    while (!signal.aborted) {
      const part = await reader.read();
      if (part.done) {
        out.end();
        return;
      }
      if (!out.write(part.value)) await once(out, 'drain', { signal });
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}
function receive(
  expected: Buffer,
  handler: MerchantHandler,
  report: () => void,
) {
  return (input: IncomingMessage, out: ServerResponse) => {
    const path = admit(input, out, expected);
    if (!path) return;
    const abort = new AbortController();
    const disconnect = () => {
      clearTimeout(timeout);
      abort.abort();
    };
    const expired = () => {
      disconnect();
      out.destroy();
    };
    const timeout = setTimeout(expired, LIMITS.cliTimeout);
    out.once('close', disconnect);
    out.once('error', disconnect);
    const invoke = async () => {
      const request = await readRequest(input, out, path, abort.signal);
      if (!request) return;
      const response = await handler(request);
      await relay(
        out,
        boundedReply(response, path, abort.signal),
        abort.signal,
      );
    };
    void invoke()
      .catch(() => {
        if (abort.signal.aborted) return;
        report();
        if (out.headersSent) out.destroy();
        else deny(out, STATUS.SERVER, ERRORS.FAILED);
      })
      .finally(() => {
        clearTimeout(timeout);
        out.off('close', disconnect);
      });
  };
}
export async function merchantServer(
  { port, token, onFailure }: Listener,
  handler: MerchantHandler,
) {
  if (!Number.isSafeInteger(port) || port < 0 || port > MAX_PORT)
    throw Error(ERRORS.CONFIG);
  checkToken(token);
  const report = () => {
    try {
      void Promise.resolve(onFailure?.()).catch(() => {});
    } catch {}
  };
  const serve = receive(digest(TOKEN_PREFIX + token), handler, report);
  const server = createServer(
    {
      requestTimeout: LIMITS.controlTimeout,
      headersTimeout: LIMITS.metadataTimeout,
    },
    serve,
  );
  server.on('checkContinue', serve);
  try {
    server.listen(port, LOCALHOST);
    await once(server, 'listening');
  } catch {
    throw Error(ERRORS.CONFIG);
  }
  server.on('error', report);
  const address = server.address();
  if (!address || typeof address === 'string') throw Error(ERRORS.CONFIG);
  let closing: Promise<void> | undefined;
  return {
    port: address.port,
    close: () =>
      (closing ??= new Promise<void>((done) => {
        const timeout = setTimeout(
          () => server.closeAllConnections(),
          LIMITS.cliTimeout,
        );
        server.close(() => {
          clearTimeout(timeout);
          done();
        });
      })),
  };
}
