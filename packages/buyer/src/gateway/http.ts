import { type IncomingMessage, type ServerResponse } from 'node:http';

import { HTTP_STATUS, LOCALHOST, ROUTES } from '@gyblos/config';

import { CHAT_ROUTES } from '../constants';
import { verifiedGatewaySocket } from '../gateway-connect';
import type { gatewayDiagnostics } from '../gateway-diagnostics';
import { forwardGateway } from '../gateway-forward';
import { gatewayAddress } from '../gateway-identity';
import { gatewayDigest, gatewayLimits } from '../gateway-limits';
import {
  gatewayBody,
  gatewayCredential,
  gatewayPath,
} from '../gateway-request';
import { GatewayServer } from '../gateway-server';
import {
  GATEWAY_CODES,
  GATEWAY_HEADERS,
  GATEWAY_HEALTH,
  GATEWAY_LIMITS,
  GATEWAY_STARTUP_CODES,
  type GatewayAddressMode,
  type GatewayTiming,
} from './constants';
import { replyGatewayError } from './errors';
import { BuyerGatewayStartupError } from './startup-error';
import { PROBE_OUTCOMES, probeUpstream } from './upstream';

export interface GatewayListenerOptions {
  port: number;
  timing: GatewayTiming;
  upstreamPort: number;
  addressMode: GatewayAddressMode;
  diagnostics: ReturnType<typeof gatewayDiagnostics>;
  unidentified: () => void;
  verified: (ready: boolean) => void;
  activity: (inFlight: number, stopping: boolean) => void;
}

const asksHealth = (request: IncomingMessage) =>
  request.method === GATEWAY_HEALTH.method &&
  request.url === GATEWAY_HEALTH.path;

function replyHealth(response: ServerResponse, ready: boolean) {
  response
    .writeHead(ready ? HTTP_STATUS.ok : HTTP_STATUS.serviceUnavailable, {
      'cache-control': GATEWAY_HEADERS.cacheControl,
    })
    .end();
}

interface GatewayState {
  stopping: boolean;
  ready: boolean;
  forceStop: AbortController;
  limits: ReturnType<typeof gatewayLimits>;
}

function initialRefusal(
  path: string | undefined,
  health: boolean,
  request: IncomingMessage,
  key: string | undefined,
) {
  if (!path && !health) return GATEWAY_CODES.NOT_FOUND;
  if (request.headers.origin !== undefined)
    return GATEWAY_CODES.BROWSER_REFUSED;
  if (!key && !health) return GATEWAY_CODES.UNAUTHORIZED;
  return undefined;
}
async function handle(
  options: GatewayListenerOptions,
  state: GatewayState,
  request: IncomingMessage,
  response: ServerResponse,
) {
  const path = gatewayPath(request);
  const health = asksHealth(request);
  if (state.stopping)
    return replyGatewayError(response, GATEWAY_CODES.SHUTTING_DOWN, path);
  const identity = gatewayAddress(request.headers, options.addressMode);
  if (!identity && !health) options.unidentified();
  const address = state.limits.address(identity);
  if (address.retry !== undefined)
    return replyGatewayError(
      response,
      GATEWAY_CODES.RATE_LIMITED,
      path,
      address.retry,
    );
  try {
    const key = gatewayCredential(request);
    const digest = key && gatewayDigest(key);
    const keyRate = digest ? state.limits.keyRate(digest) : undefined;
    const refusal = initialRefusal(path, health, request, key);
    const wait = (
      !refusal && !health && keyRate
        ? address.rates.verified
        : address.rates.unverified
    )();
    if (wait)
      return replyGatewayError(
        response,
        GATEWAY_CODES.RATE_LIMITED,
        path,
        wait,
      );
    const keyWait = !health && keyRate ? keyRate() : 0;
    if (keyWait)
      return replyGatewayError(
        response,
        GATEWAY_CODES.RATE_LIMITED,
        path,
        keyWait,
      );
    if (refusal) return replyGatewayError(response, refusal, path);
    if (!path || !key || !digest) return replyHealth(response, state.ready);
    const body = await gatewayBody(request, options.timing.requestMs);
    if (!Buffer.isBuffer(body)) return replyGatewayError(response, body, path);
    const inference =
      path === ROUTES.inference ||
      path === CHAT_ROUTES.messages ||
      path === CHAT_ROUTES.responses;
    const release = inference ? state.limits.admission(digest) : undefined;
    if (typeof release === 'string')
      return replyGatewayError(response, release, path);
    try {
      if (!state.ready)
        return replyGatewayError(
          response,
          GATEWAY_CODES.UPSTREAM_UNVERIFIED,
          path,
        );
      await dispatch(
        options,
        state,
        request,
        response,
        path,
        key,
        body,
        (status) => state.limits.authenticate(address.identity, digest, status),
      );
    } finally {
      release?.();
    }
  } finally {
    address.release();
  }
}

async function dispatch(
  options: GatewayListenerOptions,
  state: GatewayState,
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  key: string,
  body: Buffer,
  onStatus: (status: number) => void,
) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  response.once('close', abort);
  let socket;
  try {
    socket = await verifiedGatewaySocket(
      options.upstreamPort,
      options.timing,
      AbortSignal.any([controller.signal, state.forceStop.signal]),
    );
  } finally {
    response.off('close', abort);
  }
  if (typeof socket === 'string') {
    if (!controller.signal.aborted) {
      state.ready = false;
      options.verified(false);
    }
    return replyGatewayError(response, socket, path);
  }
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
    onStatus,
    port: options.upstreamPort,
    request,
    response,
    path,
    key,
    body,
    timing: options.timing,
  });
}

async function bindGateway(server: GatewayServer, port: number) {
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
    server.listen(port, LOCALHOST, () => {
      server.removeAllListeners('error');
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new BuyerGatewayStartupError(GATEWAY_STARTUP_CODES.UNKNOWN);
  }
  return address.port;
}

export async function listenGateway(options: GatewayListenerOptions) {
  const state: GatewayState = {
    limits: gatewayLimits(),
    stopping: false,
    ready: true,
    forceStop: new AbortController(),
  };
  const pending = new Set<Promise<void>>();
  const server = new GatewayServer(
    {
      maxHeaderSize: options.timing.maxHeaderBytes,
      headersTimeout: options.timing.headersMs,
      requestTimeout: options.timing.requestMs,
      keepAliveTimeout: options.timing.keepAliveMs,
    },
    (request, response) => {
      options.diagnostics.observe(request, response);
      const work = handle(options, state, request, response).catch(() =>
        replyGatewayError(response, GATEWAY_CODES.INTERNAL),
      );
      pending.add(work);
      options.activity(pending.size, state.stopping);
      void work.then(() => {
        pending.delete(work);
        options.activity(pending.size, state.stopping);
      });
    },
  );
  server.transportReport = options.diagnostics.transport;
  server.maxConnections = GATEWAY_LIMITS.connections;
  const port = await bindGateway(server, options.port);
  let verifying = false;
  const check = setInterval(() => {
    if (verifying) return;
    verifying = true;
    void probeUpstream(options.upstreamPort, options.timing.probeMs).then(
      (outcome) => {
        const verified = outcome === PROBE_OUTCOMES.VERIFIED;
        if (state.ready && !verified)
          options.diagnostics.lifecycle(GATEWAY_CODES.UPSTREAM_UNVERIFIED);
        state.ready = verified;
        options.verified(state.ready);
        verifying = false;
      },
    );
  }, options.timing.verifyMs);
  return {
    port,
    force() {
      state.forceStop.abort();
      server.closeAllConnections();
    },
    async close() {
      state.stopping = true;
      options.activity(pending.size, true);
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
