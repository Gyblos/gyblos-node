import { request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';

import { HTTP_STATUS, LOCALHOST } from '@gyblos/config';

import { FREE_BUYER, PAID_BUYER } from './constants';
import { portalEvent } from './portal-diagnostics';
import {
  PORTAL_DIAGNOSTICS as diag,
  PORTAL_CODES,
  type PortalCode,
  type PortalTiming,
} from './portal/constants';
import { replyPortalError } from './portal/errors';
import { loopbackHost } from './portal/upstream';

export interface PortalDispatch {
  onStatus: (status: number) => void;
  onPortalRefusal: (code: PortalCode) => void;
  socket: Socket;
  port: number;
  timing: PortalTiming;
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
    portalEvent(response, diag.phases.transport, diag.codes.stall);
    response.destroy();
  }
  response.once('finish', resume);
  response.once('close', () => {
    if (!response.writableFinished)
      portalEvent(response, diag.phases.transport, diag.codes.disconnect);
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

export function forwardPortal(options: PortalDispatch) {
  const {
    socket,
    onStatus,
    onPortalRefusal,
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
    const terminalRefusal = (code: PortalCode) => {
      if (
        !refusalReported &&
        !response.headersSent &&
        !response.destroyed &&
        !response.writableEnded
      ) {
        refusalReported = true;
        onPortalRefusal(code);
      }
      replyPortalError(response, code, path);
    };
    const backstop = setTimeout(() => {
      expired = true;
      terminalRefusal(PORTAL_CODES.UPSTREAM_TIMEOUT);
      upstream.destroy();
    }, timing.backstopMs);
    upstream.once('error', () => {
      if (!expired) terminalRefusal(PORTAL_CODES.UPSTREAM_FAILED);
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
        portalEvent(
          response,
          diag.phases.relay,
          diag.codes.forwarded,
          received.statusCode,
        );
        response.end();
      });
      received.once('error', () => {
        portalEvent(response, diag.phases.relay, PORTAL_CODES.UPSTREAM_FAILED);
        response.destroy();
      });
    });
  });
  upstream.end(client.method === 'POST' ? body : undefined);
  return completion;
}
