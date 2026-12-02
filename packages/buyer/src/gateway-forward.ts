import { request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';

import { HTTP_STATUS, LOCALHOST } from '@gyblos/config';

import { FREE_BUYER, PAID_BUYER } from './constants';
import { GATEWAY_CODES, type GatewayTiming } from './gateway/constants';
import { replyGatewayError } from './gateway/errors';
import { loopbackHost } from './gateway/upstream';

export interface GatewayDispatch {
  onStatus: (status: number) => void;
  socket: Socket;
  port: number;
  timing: GatewayTiming;
  request: IncomingMessage;
  response: ServerResponse;
  path: string;
  key: string;
  body: Buffer;
}

const responseHeaders = [
  'content-type',
  'cache-control',
  FREE_BUYER.noRetryHeader,
  FREE_BUYER.retryAfterHeader,
  'www-authenticate',
  'content-length',
] as const;

function downstreamWriter(response: ServerResponse, stallMs: number) {
  let paused: IncomingMessage | undefined;
  let timer: NodeJS.Timeout | undefined;
  function resume() {
    clearTimeout(timer);
    response.off('drain', resume);
    paused?.resume();
    paused = undefined;
  }
  function stalled() {
    response.destroy();
  }
  response.once('finish', resume);
  response.once('close', resume);
  return {
    write(source: IncomingMessage, chunk: Buffer) {
      if (response.destroyed || response.write(chunk)) return;
      paused = source;
      source.pause();
      response.once('drain', resume);
      timer = setTimeout(stalled, stallMs);
    },
    upstreamClosed() {
      paused = undefined;
    },
  };
}

export function forwardGateway(options: GatewayDispatch) {
  const {
    socket,
    onStatus,
    port,
    timing,
    request: client,
    response,
    path,
    key,
    body,
  } = options;
  const headers: Record<string, string> = {
    host: loopbackHost(port),
    authorization: PAID_BUYER.authScheme + ' ' + key,
  };
  if (client.method === 'POST') {
    if (client.headers['content-type'] !== undefined)
      headers['content-type'] = client.headers['content-type'];
    headers['content-length'] = String(body.length);
  }
  const upstream = request({
    host: LOCALHOST,
    port,
    method: client.method,
    path,
    headers,
    createConnection: () => socket,
  });
  const completion = new Promise<void>((resolve) => {
    const downstream = downstreamWriter(response, timing.writeStallMs);
    const backstop = setTimeout(() => {
      replyGatewayError(response, GATEWAY_CODES.UPSTREAM_TIMEOUT, path);
      upstream.destroy();
    }, timing.backstopMs);
    upstream.once('error', () =>
      replyGatewayError(response, GATEWAY_CODES.UPSTREAM_FAILED, path),
    );
    upstream.once('close', () => {
      clearTimeout(backstop);
      downstream.upstreamClosed();
      resolve();
    });
    upstream.once('response', (received) => {
      if (received.statusCode !== undefined) onStatus(received.statusCode);
      if (!response.destroyed) {
        for (const name of responseHeaders) {
          const value = received.headers[name];
          if (value !== undefined) response.setHeader(name, value);
        }
        response.writeHead(received.statusCode ?? HTTP_STATUS.badGateway);
        response.flushHeaders();
      }
      received.on('data', (chunk: Buffer) => downstream.write(received, chunk));
      received.once('end', () => response.end());
      received.once('error', () => response.destroy());
    });
  });
  upstream.end(client.method === 'POST' ? body : undefined);
  return completion;
}
