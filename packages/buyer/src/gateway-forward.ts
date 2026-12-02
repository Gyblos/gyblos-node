import { request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';

import { HTTP_STATUS, LOCALHOST } from '@gyblos/config';

import { FREE_BUYER, PAID_BUYER } from './constants';
import { gatewayEvent } from './gateway-diagnostics';
import {
  GATEWAY_DIAGNOSTICS as diag,
  GATEWAY_CODES,
  type GatewayTiming,
} from './gateway/constants';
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

export function forwardGateway(options: GatewayDispatch) {
  const { port, timing, request: client, response, path, key, body } = options;
  return new Promise<void>((resolve) => {
    const upstream = request({
      host: LOCALHOST,
      port,
      method: client.method,
      path,
      headers: outgoingHeaders(port, key, client, body.length),
      createConnection: () => options.socket,
    });
    let incoming: IncomingMessage | undefined;
    let stall: NodeJS.Timeout | undefined;
    let expired = false;
    const backstop = setTimeout(() => {
      expired = true;
      replyGatewayError(response, GATEWAY_CODES.UPSTREAM_TIMEOUT, path);
      upstream.destroy();
    }, timing.backstopMs);
    function resume() {
      clearTimeout(stall);
      stall = undefined;
      response.off('drain', resume);
      incoming?.resume();
    }
    function disconnected() {
      if (!response.writableFinished)
        gatewayEvent(response, diag.phases.transport, diag.codes.disconnect);
      resume();
    }
    response.once('finish', resume);
    response.once('close', disconnected);
    upstream.once('error', () => {
      if (!expired)
        replyGatewayError(response, GATEWAY_CODES.UPSTREAM_FAILED, path);
    });
    upstream.once('close', () => {
      clearTimeout(backstop);
      if (!stall || response.destroyed || response.writableFinished) resolve();
      else {
        response.once('finish', resolve);
        response.once('close', resolve);
      }
    });
    upstream.once('response', (received) => {
      incoming = received;
      if (received.statusCode !== undefined)
        options.onStatus(received.statusCode);
      sendHeaders(response, received);
      received.on('data', (chunk: Buffer) => {
        if (!response.destroyed && !response.write(chunk)) {
          received.pause();
          response.once('drain', resume);
          stall = setTimeout(() => {
            gatewayEvent(response, diag.phases.transport, diag.codes.stall);
            response.destroy();
          }, timing.writeStallMs);
        }
      });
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
    upstream.end(client.method === 'POST' ? body : undefined);
  });
}
