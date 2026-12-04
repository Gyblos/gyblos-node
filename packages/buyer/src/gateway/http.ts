import { type IncomingMessage, type ServerResponse } from 'node:http';

import { HTTP_STATUS, LOCALHOST, UNITS } from '@gyblos/config';
import { FREE_EXECUTION } from '@gyblos/protocol/constants';

import { verifiedGatewaySocket } from '../gateway-connect';
import type { gatewayDiagnostics } from '../gateway-diagnostics';
import type { GatewayKeyEvidenceTracker } from '../gateway-evidence';
import { forwardGateway } from '../gateway-forward';
import { gatewayAddress } from '../gateway-identity';
import { gatewayDigest, gatewayLimits } from '../gateway-limits';
import {
  bodyCapacity,
  gatewayBody,
  gatewayCredential,
  gatewayRoute,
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
  evidence: GatewayKeyEvidenceTracker;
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
function rateDecision(
  refusal: ReturnType<typeof initialRefusal>,
  health: boolean,
  rates: { unverified: () => number; verified: () => number },
  keyRate?: () => number,
) {
  const wait = (
    !refusal && !health && keyRate ? rates.verified : rates.unverified
  )();
  if (wait) return { code: GATEWAY_CODES.RATE_LIMITED, retry: wait };
  const keyWait = !health && keyRate ? keyRate() : 0;
  if (refusal) return { code: refusal };
  if (keyWait) return { code: GATEWAY_CODES.RATE_LIMITED, retry: keyWait };
  return undefined;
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
  const key = gatewayCredential(request);
  const digest = key && gatewayDigest(key);
  const refuse = (
    code: Parameters<typeof replyGatewayError>[1],
    retry?: number,
  ) => {
    if (digest) options.evidence.refused(digest, code);
    return replyGatewayError(response, code, path, retry);
  };
  if (state.stopping) return refuse(GATEWAY_CODES.SHUTTING_DOWN);
  const identity = gatewayAddress(request.headers, options.addressMode);
  if (!identity && !health) options.unidentified();
  const address = state.limits.address(identity);
  if (address.retry !== undefined)
    return refuse(GATEWAY_CODES.RATE_LIMITED, address.retry);
  let releaseBody: (() => void) | undefined;
  try {
    const refusal = rateDecision(
      initialRefusal(path, health, request, key),
      health,
      address.rates,
      digest ? state.limits.keyRate(digest) : undefined,
    );
    if (refusal) return refuse(refusal.code, refusal.retry);
    if (!path || !key || !digest)
      return replyHealth(request, response, state.ready);
    const capacity = bodyCapacity(request);
    if (capacity > FREE_EXECUTION.requestBytes)
      return refuse(GATEWAY_CODES.REQUEST_TOO_LARGE);
    releaseBody = state.limits.reserveBody(capacity);
    if (!releaseBody) return refuse(GATEWAY_CODES.BUSY);
    const body = await gatewayBody(request, options.timing.requestMs, () => {
      if (request.headers.expect?.toLowerCase() === '100-continue')
        response.writeContinue();
    });
    if (!Buffer.isBuffer(body)) return refuse(body);
    const release = route?.inference
      ? state.limits.admission(digest)
      : undefined;
    if (typeof release === 'string') return refuse(release);
    try {
      if (!state.ready) return refuse(GATEWAY_CODES.UPSTREAM_UNVERIFIED);
      await dispatch(
        options,
        state,
        request,
        response,
        path,
        key,
        body,
        (status) => {
          state.limits.authenticate(address.identity, digest, status);
          options.evidence.upstream(digest, status);
        },
      );
    } finally {
      release?.();
    }
  } finally {
    releaseBody?.();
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
  const digest = gatewayDigest(key);
  options.evidence.forwarded(digest);
  try {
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
    const refuse = (code: Parameters<typeof replyGatewayError>[1]) => {
      options.evidence.refused(gatewayDigest(key), code);
      return replyGatewayError(response, code, path);
    };
    if (typeof socket === 'string') return refuse(socket);
    if (response.destroyed || state.stopping || !state.ready) {
      socket.destroy();
      return refuse(
        state.stopping
          ? GATEWAY_CODES.SHUTTING_DOWN
          : GATEWAY_CODES.UPSTREAM_UNVERIFIED,
      );
    }
    await forwardGateway({
      socket,
      onStatus,
      onGatewayRefusal: (code) => options.evidence.refused(digest, code),
      port: options.upstreamPort,
      request,
      response,
      path,
      key,
      body,
      timing: options.timing,
    });
  } finally {
    options.evidence.finished(digest);
  }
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

function gatewayState(options: GatewayListenerOptions) {
  let generation = 0;
  let applied = 0;
  const state: GatewayState = {
    limits: gatewayLimits(),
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
        if (state.ready && !verified)
          options.diagnostics.lifecycle(GATEWAY_CODES.UPSTREAM_UNVERIFIED);
        state.ready = verified;
        options.verified(verified);
      }
      return verified && state.ready;
    },
    forceStop: new AbortController(),
  };
  return state;
}

function listenerDescriptor(server: GatewayServer) {
  if (process.platform === 'win32') return undefined;
  const handle: unknown = '_handle' in server ? server._handle : undefined;
  if (
    typeof handle !== 'object' ||
    !handle ||
    !('fd' in handle) ||
    typeof handle.fd !== 'number' ||
    !Number.isSafeInteger(handle.fd) ||
    handle.fd < 0
  )
    throw new BuyerGatewayStartupError(GATEWAY_STARTUP_CODES.UNKNOWN);
  return handle.fd;
}

export async function listenGateway(options: GatewayListenerOptions) {
  const state = gatewayState(options);
  const pending = new Set<Promise<void>>();
  const onRequest = (request: IncomingMessage, response: ServerResponse) => {
    options.diagnostics.observe(request, response);
    const work = handle(options, state, request, response).catch(() => {
      const key = gatewayCredential(request);
      if (key)
        options.evidence.refused(gatewayDigest(key), GATEWAY_CODES.INTERNAL);
      replyGatewayError(response, GATEWAY_CODES.INTERNAL);
    });
    pending.add(work);
    options.activity(pending.size, state.stopping);
    void work.then(() => {
      pending.delete(work);
      options.activity(pending.size, state.stopping);
    });
  };
  const server = new GatewayServer(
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
  server.transportReport = options.diagnostics.transport;
  server.maxConnections = GATEWAY_LIMITS.connections;
  const port = await bindGateway(server, options.port);
  const stopExpiry = state.limits.startExpiry();
  let verifying = false;
  const check = setInterval(() => {
    if (verifying) return;
    verifying = true;
    void state.verify().finally(() => {
      verifying = false;
    });
  }, options.timing.verifyMs);
  function beginDrain() {
    state.stopping = true;
    options.activity(pending.size, true);
    clearInterval(check);
  }
  return {
    async drain() {
      beginDrain();
      await Promise.all(pending);
    },
    port,
    listenerDescriptor: () => listenerDescriptor(server),
    force() {
      state.forceStop.abort();
      server.closeAllConnections();
    },
    async close() {
      beginDrain();
      const closed = new Promise<void>((resolve) =>
        server.close(() => resolve()),
      );
      await Promise.all(pending);
      server.closeAllConnections();
      await closed;
      stopExpiry();
    },
  };
}
