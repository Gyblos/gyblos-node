import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';

import { HTTP_STATUS, LOCALHOST } from '@gyblos/config';

import {
  GATEWAY_CODES,
  GATEWAY_HEADERS,
  GATEWAY_HEALTH,
  GATEWAY_STARTUP_CODES,
  type GatewayTiming,
} from './constants';
import { replyGatewayError } from './errors';
import { BuyerGatewayStartupError } from './startup-error';

export interface GatewayListenerOptions {
  port: number;
  timing: GatewayTiming;
  ready: () => boolean;
}

const asksHealth = (request: IncomingMessage) =>
  request.method === GATEWAY_HEALTH.method &&
  request.url === GATEWAY_HEALTH.path;

function replyHealth(response: ServerResponse, ready: boolean) {
  response
    .writeHead(ready ? HTTP_STATUS.ok : HTTP_STATUS.serviceUnavailable, {
      'content-type': GATEWAY_HEADERS.contentType,
      'cache-control': GATEWAY_HEADERS.cacheControl,
    })
    .end(
      JSON.stringify({
        status: ready ? GATEWAY_HEALTH.ready : GATEWAY_HEALTH.unavailable,
      }),
    );
}

export async function listenGateway(options: GatewayListenerOptions) {
  let stopping = false;
  let inflight = 0;
  let drained: (() => void) | undefined;
  const server = createServer(
    {
      maxHeaderSize: options.timing.maxHeaderBytes,
      headersTimeout: options.timing.headersMs,
      requestTimeout: options.timing.requestMs,
      keepAliveTimeout: options.timing.keepAliveMs,
    },
    (request, response) => {
      inflight++;
      response.once('close', () => {
        inflight--;
        if (inflight === 0) drained?.();
      });
      if (stopping)
        return replyGatewayError(response, GATEWAY_CODES.SHUTTING_DOWN);
      if (asksHealth(request)) return replyHealth(response, options.ready());
      replyGatewayError(response, GATEWAY_CODES.NOT_FOUND);
    },
  );
  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) =>
      reject(
        new BuyerGatewayStartupError(
          error.code === 'EADDRINUSE'
            ? GATEWAY_STARTUP_CODES.PORT_IN_USE
            : GATEWAY_STARTUP_CODES.UNKNOWN,
        ),
      ),
    );
    server.listen(options.port, LOCALHOST, () => {
      server.removeAllListeners('error');
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new BuyerGatewayStartupError(GATEWAY_STARTUP_CODES.UNKNOWN);
  }
  return {
    port: address.port,
    async close(drainMs: number) {
      stopping = true;
      const closed = new Promise<void>((resolve) =>
        server.close(() => resolve()),
      );
      if (inflight > 0)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, drainMs);
          drained = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      server.closeAllConnections();
      await closed;
    },
  };
}
