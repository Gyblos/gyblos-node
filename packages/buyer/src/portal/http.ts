import { type IncomingMessage, type ServerResponse } from 'node:http';

import { HTTP_STATUS, LOCALHOST, UNITS } from '@gyblos/config';
import { FREE_EXECUTION } from '@gyblos/protocol/constants';

import { verifiedPortalSocket } from '../portal-connect';
import type { portalDiagnostics } from '../portal-diagnostics';
import type { PortalKeyEvidenceTracker } from '../portal-evidence';
import { forwardPortal } from '../portal-forward';
import { portalAddress } from '../portal-identity';
import { portalDigest, portalLimits } from '../portal-limits';
import {
  bodyCapacity,
  portalBody,
  portalCredential,
  portalRoute,
} from '../portal-request';
import { PortalServer } from '../portal-server';
import {
  PORTAL_CODES,
  PORTAL_HEADERS,
  PORTAL_HEALTH,
  PORTAL_LIMITS,
  PORTAL_STARTUP_CODES,
  type PortalAddressMode,
  type PortalTiming,
} from './constants';
import { replyPortalError } from './errors';
import { BuyerPortalStartupError } from './startup-error';
import { PROBE_OUTCOMES, probeUpstream } from './upstream';

export interface PortalListenerOptions {
  port: number;
  timing: PortalTiming;
  upstreamPort: number;
  addressMode: PortalAddressMode;
  diagnostics: ReturnType<typeof portalDiagnostics>;
  unidentified: () => void;
  verified: (ready: boolean) => void;
  activity: (inFlight: number, stopping: boolean) => void;
  evidence: PortalKeyEvidenceTracker;
}

const asksHealth = (request: IncomingMessage) =>
  request.method === PORTAL_HEALTH.method &&
  request.url?.split('?', 1)[0] === PORTAL_HEALTH.path;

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
      'cache-control': PORTAL_HEADERS.cacheControl,
    })
    .end();
}

interface PortalState {
  stopping: boolean;
  ready: boolean;
  verify: () => Promise<boolean>;
  forceStop: AbortController;
  limits: ReturnType<typeof portalLimits>;
}

function initialRefusal(
  path: string | undefined,
  health: boolean,
  request: IncomingMessage,
  key: string | undefined,
) {
  if (!path && !health) return PORTAL_CODES.NOT_FOUND;
  if (request.headers.origin !== undefined) return PORTAL_CODES.BROWSER_REFUSED;
  if (!key && !health) return PORTAL_CODES.UNAUTHORIZED;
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
  if (wait) return { code: PORTAL_CODES.RATE_LIMITED, retry: wait };
  const keyWait = !health && keyRate ? keyRate() : 0;
  if (refusal) return { code: refusal };
  if (keyWait) return { code: PORTAL_CODES.RATE_LIMITED, retry: keyWait };
  return undefined;
}

async function handle(
  options: PortalListenerOptions,
  state: PortalState,
  request: IncomingMessage,
  response: ServerResponse,
) {
  const route = portalRoute(request);
  const path = route?.path;
  const health = asksHealth(request);
  const key = portalCredential(request);
  const digest = key && portalDigest(key);
  const refuse = (
    code: Parameters<typeof replyPortalError>[1],
    retry?: number,
  ) => {
    if (digest) options.evidence.refused(digest, code);
    return replyPortalError(response, code, path, retry);
  };
  if (state.stopping) return refuse(PORTAL_CODES.SHUTTING_DOWN);
  const identity = portalAddress(request.headers, options.addressMode);
  if (!identity && !health) options.unidentified();
  const address = state.limits.address(identity);
  if (address.retry !== undefined)
    return refuse(PORTAL_CODES.RATE_LIMITED, address.retry);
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
      return refuse(PORTAL_CODES.REQUEST_TOO_LARGE);
    releaseBody = state.limits.reserveBody(capacity);
    if (!releaseBody) return refuse(PORTAL_CODES.BUSY);
    const body = await portalBody(request, options.timing.requestMs, () => {
      if (request.headers.expect?.toLowerCase() === '100-continue')
        response.writeContinue();
    });
    if (!Buffer.isBuffer(body)) return refuse(body);
    const release = route?.inference
      ? state.limits.admission(digest)
      : undefined;
    if (typeof release === 'string') return refuse(release);
    try {
      if (!state.ready) return refuse(PORTAL_CODES.UPSTREAM_UNVERIFIED);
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
  options: PortalListenerOptions,
  state: PortalState,
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  key: string,
  body: Buffer,
  onStatus: (status: number) => void,
) {
  const digest = portalDigest(key);
  options.evidence.forwarded(digest);
  try {
    const controller = new AbortController();
    const abort = () => controller.abort();
    response.once('close', abort);
    let socket;
    try {
      socket = await verifiedPortalSocket(
        options.upstreamPort,
        options.timing,
        AbortSignal.any([controller.signal, state.forceStop.signal]),
        state.verify,
      );
    } finally {
      response.off('close', abort);
    }
    const refuse = (code: Parameters<typeof replyPortalError>[1]) => {
      options.evidence.refused(portalDigest(key), code);
      return replyPortalError(response, code, path);
    };
    if (typeof socket === 'string') return refuse(socket);
    if (response.destroyed || state.stopping || !state.ready) {
      socket.destroy();
      return refuse(
        state.stopping
          ? PORTAL_CODES.SHUTTING_DOWN
          : PORTAL_CODES.UPSTREAM_UNVERIFIED,
      );
    }
    await forwardPortal({
      socket,
      onStatus,
      onPortalRefusal: (code) => options.evidence.refused(digest, code),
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

async function bindPortal(server: PortalServer, port: number) {
  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) =>
      reject(
        new BuyerPortalStartupError(
          error.code === 'EADDRINUSE'
            ? PORTAL_STARTUP_CODES.PORT_IN_USE
            : PORTAL_STARTUP_CODES.UNKNOWN,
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
    throw new BuyerPortalStartupError(PORTAL_STARTUP_CODES.UNKNOWN);
  }
  return address.port;
}

function portalState(options: PortalListenerOptions) {
  let generation = 0;
  let applied = 0;
  const state: PortalState = {
    limits: portalLimits(),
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
          options.diagnostics.lifecycle(PORTAL_CODES.UPSTREAM_UNVERIFIED);
        state.ready = verified;
        options.verified(verified);
      }
      return verified && state.ready;
    },
    forceStop: new AbortController(),
  };
  return state;
}

function listenerDescriptor(server: PortalServer) {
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
    throw new BuyerPortalStartupError(PORTAL_STARTUP_CODES.UNKNOWN);
  return handle.fd;
}

export async function listenPortal(options: PortalListenerOptions) {
  const state = portalState(options);
  const pending = new Set<Promise<void>>();
  const onRequest = (request: IncomingMessage, response: ServerResponse) => {
    options.diagnostics.observe(request, response);
    const work = handle(options, state, request, response).catch(() => {
      const key = portalCredential(request);
      if (key)
        options.evidence.refused(portalDigest(key), PORTAL_CODES.INTERNAL);
      replyPortalError(response, PORTAL_CODES.INTERNAL);
    });
    pending.add(work);
    options.activity(pending.size, state.stopping);
    void work.then(() => {
      pending.delete(work);
      options.activity(pending.size, state.stopping);
    });
  };
  const server = new PortalServer(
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
  server.maxConnections = PORTAL_LIMITS.connections;
  const port = await bindPortal(server, options.port);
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
