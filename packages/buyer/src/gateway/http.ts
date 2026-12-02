import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';

import { HTTP_STATUS, LOCALHOST, UNITS } from '@gyblos/config';

import { verifiedGatewaySocket } from '../gateway-connect';
import { forwardGateway } from '../gateway-forward';
import {
  gatewayBody,
  gatewayCredential,
  gatewayRoute,
} from '../gateway-request';
import {
  GATEWAY_CODES,
  GATEWAY_HEADERS,
  GATEWAY_HEALTH,
  GATEWAY_STARTUP_CODES,
  type GatewayTiming,
} from './constants';
import { replyGatewayError } from './errors';
import { BuyerGatewayStartupError } from './startup-error';
import { PROBE_OUTCOMES, probeUpstream } from './upstream';

export interface GatewayListenerOptions {
  port: number;
  timing: GatewayTiming;
  upstreamPort: number;
}

const asksHealth = (request: IncomingMessage) =>
  request.method === GATEWAY_HEALTH.method &&
  request.url?.split('?', 1)[0] === GATEWAY_HEALTH.path;

function replyHealth(
  request: IncomingMessage,
  response: ServerResponse,
  ready: boolean,
) {
  if (
    request.headers['transfer-encoding'] ||
    Number(request.headers['content-length']) > 0
  )
    response.shouldKeepAlive = false;
  response
    .writeHead(ready ? HTTP_STATUS.ok : HTTP_STATUS.serviceUnavailable, {
      'cache-control': GATEWAY_HEADERS.cacheControl,
    })
    .end();
}

interface GatewayState {
  stopping: boolean;
  ready: boolean;
  verify: () => Promise<boolean>;
  forceStop: AbortController;
}

async function handle(
  options: GatewayListenerOptions,
  state: GatewayState,
  request: IncomingMessage,
  response: ServerResponse,
) {
  const route = gatewayRoute(request);
  const path = route?.path;
  const health = asksHealth(request);
  if (state.stopping)
    return replyGatewayError(response, GATEWAY_CODES.SHUTTING_DOWN, path);
  if (!path && !health)
    return replyGatewayError(response, GATEWAY_CODES.NOT_FOUND);
  if (request.headers.origin !== undefined)
    return replyGatewayError(response, GATEWAY_CODES.BROWSER_REFUSED, path);
  if (!path) return replyHealth(request, response, state.ready);
  const key = gatewayCredential(request);
  if (!key)
    return replyGatewayError(response, GATEWAY_CODES.UNAUTHORIZED, path);
  const body = await gatewayBody(request, options.timing.requestMs, () => {
    if (request.headers.expect?.toLowerCase() === '100-continue')
      response.writeContinue();
  });
  if (!Buffer.isBuffer(body)) return replyGatewayError(response, body, path);
  if (!state.ready)
    return replyGatewayError(response, GATEWAY_CODES.UPSTREAM_UNVERIFIED, path);
  const controller = new AbortController();
  const abort = () => controller.abort();
  response.once('close', abort);
  let socket;
  try {
    socket = await verifiedGatewaySocket(
      options.upstreamPort,
      options.timing,
      AbortSignal.any([controller.signal, state.forceStop.signal]),
      state.verify,
    );
  } finally {
    response.off('close', abort);
  }
  if (typeof socket === 'string')
    return replyGatewayError(response, socket, path);
  if (response.destroyed || state.stopping || !state.ready) {
    socket.destroy();
    return replyGatewayError(
      response,
      state.stopping
        ? GATEWAY_CODES.SHUTTING_DOWN
        : GATEWAY_CODES.UPSTREAM_UNVERIFIED,
      path,
    );
  }
  await forwardGateway({
    socket,
    port: options.upstreamPort,
    request,
    response,
    path,
    key,
    body,
    timing: options.timing,
  });
}

function gatewayState(options: GatewayListenerOptions) {
  let generation = 0;
  let applied = 0;
  const state: GatewayState = {
    stopping: false,
    ready: true,
    async verify() {
      const version = ++generation;
      const outcome = await probeUpstream(
        options.upstreamPort,
        options.timing.probeMs,
      );
      const verified = outcome === PROBE_OUTCOMES.VERIFIED;
      if (version >= applied) {
        applied = version;
        state.ready = verified;
      }
      return verified && state.ready;
    },
    forceStop: new AbortController(),
  };
  return state;
}

export async function listenGateway(options: GatewayListenerOptions) {
  const state = gatewayState(options);
  const pending = new Set<Promise<void>>();
  const onRequest = (request: IncomingMessage, response: ServerResponse) => {
    const work = handle(options, state, request, response).catch(() =>
      replyGatewayError(response, GATEWAY_CODES.INTERNAL),
    );
    pending.add(work);
    void work.then(() => pending.delete(work));
  };
  const server = createServer(
    {
      maxHeaderSize: options.timing.maxHeaderBytes,
      headersTimeout: options.timing.headersMs,
      requestTimeout: 0,
      connectionsCheckingInterval: Math.min(
        UNITS.millisecondsPerSecond,
        options.timing.headersMs,
      ),
      keepAliveTimeout: options.timing.keepAliveMs,
    },
    onRequest,
  );
  server.maxHeadersCount = 0;
  server.on('checkContinue', onRequest);
  server.on('checkExpectation', onRequest);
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
  let verifying = false;
  const check = setInterval(() => {
    if (verifying) return;
    verifying = true;
    void state.verify().finally(() => {
      verifying = false;
    });
  }, options.timing.verifyMs);
  return {
    port: address.port,
    force() {
      state.forceStop.abort();
      server.closeAllConnections();
    },
    async close() {
      state.stopping = true;
      clearInterval(check);
      const closed = new Promise<void>((resolve) =>
        server.close(() => resolve()),
      );
      await Promise.all(pending);
      server.closeAllConnections();
      await closed;
    },
  };
}
