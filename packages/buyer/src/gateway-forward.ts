import { request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';

import { HTTP_STATUS, LOCALHOST } from '@gyblos/config';

import { FREE_BUYER, PAID_BUYER } from './constants';
import { gatewayEvent } from './gateway-diagnostics';
import {
  GATEWAY_DIAGNOSTICS as diag,
  GATEWAY_CODES,
  type GatewayCode,
  type GatewayTiming,
} from './gateway/constants';
import { replyGatewayError } from './gateway/errors';
import { loopbackHost } from './gateway/upstream';

export interface GatewayDispatch {
  onStatus: (status: number) => void;
  onGatewayRefusal: (code: GatewayCode) => void;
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

function outgoingHeaders(
  port: number,
  key: string,
  client: IncomingMessage,
  size: number,
) {
  const headers: Record<string, string> = {
    host: loopbackHost(port),
    authorization: PAID_BUYER.authScheme + ' ' + key,
  };
  if (client.method === 'POST') {
    if (client.headers['content-type'] !== undefined)
      headers['content-type'] = client.headers['content-type'];
    headers['content-length'] = String(size);
  }
  return headers;
}

function sendHeaders(response: ServerResponse, received: IncomingMessage) {
  if (response.destroyed) return;
  for (const name of responseHeaders) {
    const value = received.headers[name];
    if (value !== undefined) response.setHeader(name, value);
  }
  response.writeHead(received.statusCode ?? HTTP_STATUS.badGateway);
  response.flushHeaders();
}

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
    gatewayEvent(response, diag.phases.transport, diag.codes.stall);
    response.destroy();
  }
  response.once('finish', resume);
  response.once('close', () => {
    if (!response.writableFinished)
      gatewayEvent(response, diag.phases.transport, diag.codes.disconnect);
    resume();
  });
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
    onGatewayRefusal,
    port,
    timing,
    request: client,
    response,
    path,
    key,
    body,
  } = options;
  const upstream = request({
    host: LOCALHOST,
    port,
    method: client.method,
    path,
    headers: outgoingHeaders(port, key, client, body.length),
    createConnection: () => socket,
  });
  const completion = new Promise<void>((resolve) => {
    const downstream = downstreamWriter(response, timing.writeStallMs);
    let expired = false;
    let refusalReported = false;
    const terminalRefusal = (code: GatewayCode) => {
      if (
        !refusalReported &&
        !response.headersSent &&
        !response.destroyed &&
        !response.writableEnded
      ) {
        refusalReported = true;
        onGatewayRefusal(code);
      }
      replyGatewayError(response, code, path);
    };
    const backstop = setTimeout(() => {
      expired = true;
      terminalRefusal(GATEWAY_CODES.UPSTREAM_TIMEOUT);
      upstream.destroy();
    }, timing.backstopMs);
    upstream.once('error', () => {
      if (!expired) terminalRefusal(GATEWAY_CODES.UPSTREAM_FAILED);
    });
    upstream.once('close', () => {
      clearTimeout(backstop);
      downstream.upstreamClosed();
      resolve();
    });
    upstream.once('response', (received) => {
      if (received.statusCode !== undefined) onStatus(received.statusCode);
      sendHeaders(response, received);
      received.on('data', (chunk: Buffer) => downstream.write(received, chunk));
      received.once('end', () => {
        gatewayEvent(
          response,
          diag.phases.relay,
          diag.codes.forwarded,
          received.statusCode,
        );
        response.end();
      });
      received.once('error', () => {
        gatewayEvent(
          response,
          diag.phases.relay,
          GATEWAY_CODES.UPSTREAM_FAILED,
        );
        response.destroy();
      });
    });
  });
  upstream.end(client.method === 'POST' ? body : undefined);
  return completion;
}
