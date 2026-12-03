import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

export const UPSTREAM_UNAUTHORIZED = 'PAID_BUYER_UNAUTHORIZED';

export interface UpstreamRequest {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingHttpHeaders;
  rawHeaders: string[];
  body: Buffer;
}

export type UpstreamHandler = (
  request: IncomingMessage,
  response: ServerResponse,
  body: Buffer,
) => void | Promise<void>;

export const UPSTREAM_MODES = {
  PAID: 'paid',
  FREE: 'free',
  SILENT: 'silent',
} as const;
type UpstreamMode = (typeof UPSTREAM_MODES)[keyof typeof UPSTREAM_MODES];

function unauthorized(response: ServerResponse) {
  response
    .writeHead(401, {
      'content-type': 'application/json',
      'www-authenticate': 'Bearer',
      'x-should-retry': 'false',
    })
    .end(
      JSON.stringify({
        error: {
          message: UPSTREAM_UNAUTHORIZED,
          type: 'gyblos_error',
          param: null,
          code: UPSTREAM_UNAUTHORIZED,
        },
      }),
    );
}

const echo: UpstreamHandler = (_request, response, body) => {
  response
    .writeHead(200, { 'content-type': 'application/json' })
    .end(JSON.stringify({ ok: true, bytes: body.length }));
};

export async function syntheticBuyer(
  options: { mode?: UpstreamMode; port?: number } = {},
) {
  const received: UpstreamRequest[] = [];
  let started = 0;
  let mode: UpstreamMode = options.mode ?? UPSTREAM_MODES.PAID;
  let handler: UpstreamHandler = echo;
  const server = createServer((request, response) => {
    if (
      request.headers.authorization !== undefined ||
      request.headers['x-api-key'] !== undefined
    )
      started++;
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.once('end', () => {
      const body = Buffer.concat(chunks);
      received.push({
        method: request.method,
        url: request.url,
        headers: request.headers,
        rawHeaders: request.rawHeaders,
        body,
      });
      if (mode === UPSTREAM_MODES.SILENT) return;
      if (mode === UPSTREAM_MODES.FREE) {
        response
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ object: 'list', data: [] }));
        return;
      }
      if (
        request.headers.authorization === undefined &&
        request.headers['x-api-key'] === undefined
      ) {
        unauthorized(response);
        return;
      }
      void handler(request, response, body);
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(options.port ?? 0, '127.0.0.1', resolve),
  );
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    received,
    get started() {
      return started;
    },
    forwarded: () => received.filter((item) => item.headers.authorization),
    setMode(next: UpstreamMode) {
      mode = next;
    },
    setHandler(next: UpstreamHandler) {
      handler = next;
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
export type SyntheticBuyer = Awaited<ReturnType<typeof syntheticBuyer>>;

export async function unusedPort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

export function gatewayLatch<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
