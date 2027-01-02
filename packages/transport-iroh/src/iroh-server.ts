// Seller-side Iroh server: admits connections, rate-limits peers and bridges each bounded request to the
// local inference origin under ingress and egress deadlines.
import {
  HTTP_STATUS,
  TRANSPORT_LIMITS,
  TRANSPORT_TIMEOUTS,
  type TransportLimits,
} from '@gyblos/config';
import { ControlAdmission } from '@gyblos/core/control-admission';
import {
  CONTROL_ALPN,
  FREE_EXECUTION,
  FREE_STREAM,
  GYBLOS_ALPN,
  RECEIPT_CHANNEL,
} from '@gyblos/protocol/constants';
import type {
  PeerStream as BiStream,
  SellerConnection as Connection,
  SellerEndpoint,
} from '@gyblos/protocol/peer';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';
import { SESSION_STOP } from '@gyblos/protocol/session-stop';
import { SESSION_TOP_UP } from '@gyblos/protocol/session-top-up';

import {
  connectionFamily,
  connectionSource,
  createConnectionAdmission,
  isPaidAlpn,
  takesPlace,
} from './admission';
import {
  admitBatchQuery,
  admitBatchTurn,
  createTurnlessApprovals,
  negotiatedService,
  uncountedBusy,
} from './batch-admission';
import {
  handleBatchChannelConnection,
  type BatchChannelService,
} from './batch-server';
import { handleStopConnection } from './batch-stop-server';
import { handleTopUpConnection } from './batch-top-up-server';
import { HTTP_OVER_IROH, IROH_DEADLINES } from './constants';
import { refusalClose } from './control-refusal';
import { handleControlConnection, type ControlService } from './control-server';
import { withDeadline } from './deadline';
import {
  handleFreeExecutionConnection,
  type FreeExecutionService,
} from './free-server';
import { handleIrohConnection } from './iroh-connection';
import { createPeerLimiter } from './limiter';
import { loopbackRequest } from './loopback';
import { relayOnlyAllows } from './paths';
import {
  createPeerConnections,
  servePeerListeners,
  slotOf,
} from './peer-connections';
import { createConnectionPlaces } from './quiet-places';
import { createReceiptServer } from './receipt-server';
import type { ReceiptService } from './receipt-service';
import { decodeRequest, encodeResponse } from './wire';

const { streamCloseCode } = HTTP_OVER_IROH;
const { connectMs, requestMs } = TRANSPORT_TIMEOUTS;
const REQUEST_BYTES = HTTP_OVER_IROH.bodyBytes + HTTP_OVER_IROH.headerBytes;

export function serveIroh(
  listeners: SellerEndpoint | readonly SellerEndpoint[],
  origin: string,
  relayOnly = false,
  control?: ControlService,
  freeExecution?: FreeExecutionService,
  limits: TransportLimits = TRANSPORT_LIMITS,
  receipts?: ReceiptService,
  batchSessions?: BatchChannelService,
  onListenerEnd?: (endpoint: SellerEndpoint) => void,
) {
  const receiptServer = receipts ? createReceiptServer(receipts) : undefined;
  const limiter = createPeerLimiter(Date.now, limits);
  const admission = createConnectionAdmission(undefined, limits);
  const sessionQueries = new ControlAdmission(() => performance.now());
  const places = createConnectionPlaces();
  const collect = createTurnlessApprovals(Math.ceil(limits.maxConcurrent / 2));
  const streamPeers = new Set<string>();
  const held = createPeerConnections();
  let streamsActive = 0;
  let closed = false;

  // Relay-only refuses every path except the relay and a same-machine loopback path.
  const routeAllowed = (connection: Connection) =>
    !relayOnly || relayOnlyAllows(connection);

  async function respond(
    stream: BiStream,
    connection: Connection,
    signal: AbortSignal,
  ) {
    const peer = connection.remoteId().toString();
    const close = () => connection.close(streamCloseCode, []);
    if (streamsActive >= limits.maxEgressConcurrent || streamPeers.has(peer)) {
      close();
      return;
    }
    streamsActive++;
    streamPeers.add(peer);
    try {
      const bytes = await withDeadline(
        stream.recv.readToEnd(REQUEST_BYTES),
        IROH_DEADLINES.ingressMs,
        close,
      );
      const request = decodeRequest(Uint8Array.from(bytes));
      const release = limiter.enter(peer);
      let response;
      if (!release) {
        response = {
          status: HTTP_STATUS.tooManyRequests,
          headers: { 'content-type': 'application/json' },
          body: Buffer.from('{"error":"Request limit reached"}'),
        };
      } else {
        const controller = new AbortController();
        const abort = () => controller.abort();
        const source = (async () => {
          try {
            if (signal.aborted) throw new Error('Connection closed.');
            if (!routeAllowed(connection))
              throw new Error('Direct paths disabled by seller policy.');
            return await loopbackRequest(
              origin,
              request,
              AbortSignal.any([signal, controller.signal]),
            );
          } finally {
            release();
          }
        })();
        response = await withDeadline(source, requestMs, () => {
          abort();
          close();
        });
      }
      if (!routeAllowed(connection)) throw new Error('Unexpected direct path.');
      const sending = (async () => {
        await stream.send.writeAll([...encodeResponse(response)]);
        await stream.send.finish();
      })();
      let expired = false;
      try {
        await withDeadline(sending, IROH_DEADLINES.egressMs, () => {
          expired = true;
          close(); // Native reset shares the blocked writer's mutex.
        });
      } catch (error) {
        if (expired) await sending.catch(() => undefined);
        throw error;
      }
    } catch {
      close();
    } finally {
      streamsActive--;
      streamPeers.delete(peer);
    }
  }

  async function receiptConnection(
    connection: Connection,
    signal: AbortSignal,
    peer: string,
  ) {
    // Receipts and control queries follow a request the buyer already paid quota for; they keep their own
    // admission and are not counted as requests again.
    await receiptServer?.handle(
      connection,
      signal,
      () => (routeAllowed(connection) ? limiter.enterControl() : undefined),
      () => closed,
      () => routeAllowed(connection),
    );
  }

  async function servePaid(
    alpn: string,
    connection: Connection,
    service: BatchChannelService,
    { signal }: AbortController,
    mine: ReturnType<typeof held.hold>,
  ) {
    const peer = connection.remoteId().toString();
    const isClosed = () => closed;
    const allowed = () => routeAllowed(connection);
    if (alpn === SESSION_TOP_UP.alpn)
      return handleTopUpConnection(
        connection,
        service,
        signal,
        (querySignal) => admitBatchQuery(sessionQueries, peer, querySignal),
        mine.serve,
        isClosed,
        allowed,
      );
    if (alpn === SESSION_STOP.alpn) {
      const stops = held.stopping(service);
      const mayStop = () => allowed() && answering(peer);
      return handleStopConnection(connection, stops, signal, isClosed, mayStop);
    }
    const multiplexed = alpn === SESSION_BLOCKS.windowAlpn;
    const negotiated = negotiatedService(mine.watch(service), multiplexed);
    if (!negotiated) return connection.close(streamCloseCode, []);
    const turn = {
      limiter,
      queries: sessionQueries,
      batchSessions: multiplexed ? service : undefined,
      peer,
      allowed,
      serve: mine.serve,
      collect,
    };
    await handleBatchChannelConnection(
      connection,
      uncountedBusy(negotiated, () => limiter.restore(peer)),
      signal,
      (querySignal) => admitBatchTurn(turn, querySignal),
      isClosed,
      allowed,
      {
        admit: () => limiter.consume(peer),
        delivered: () => limiter.delivered(peer),
      },
      alpn === SESSION_BLOCKS.alpn || multiplexed,
      mine.first,
      turn.batchSessions?.blockWindow,
    );
  }

  const answering = (peer: string) => held.answering(peer, batchSessions);
  function leasesFor(peer: string, alpn: string, paid: boolean) {
    if (!held.expects(peer, alpn, batchSessions)) return undefined;
    const family = connectionFamily(alpn);
    const register = paid ? limiter.registerQuery : limiter.register;
    return admission.established(
      peer,
      family,
      paid ? () => held.replace(slotOf(peer, alpn)) : undefined,
      places.oldestQuiet,
      () => register(peer, family),
    );
  }

  async function handle(connection: Connection) {
    const peer = connection.remoteId().toString();
    const alpn = Buffer.from(connection.alpn()).toString();
    const paid = isPaidAlpn(alpn) && batchSessions !== undefined;
    const refusal = () => refusalClose(alpn, limiter.limitedMs(peer));
    const first = await held.firstStream(peer, alpn, connection);
    const release = leasesFor(peer, alpn, paid);
    if (!release) return connection.close(...refusal());
    places.take(connection, release, takesPlace(alpn));
    const leave = () => places.leave(connection);
    const controller = new AbortController();
    const abort = () => controller.abort();
    void connection.closed().then(abort, abort);
    try {
      if (alpn === RECEIPT_CHANNEL.alpn && receiptServer) {
        await receiptConnection(connection, controller.signal, peer);
        return;
      }
      if (alpn === CONTROL_ALPN && control) {
        await handleControlConnection(
          connection,
          control,
          controller.signal,
          () => {
            if (!routeAllowed(connection)) return undefined;
            return limiter.enterControl();
          },
          () => closed,
          () => routeAllowed(connection),
        );
        return;
      }
      if (
        (alpn === FREE_EXECUTION.alpn || alpn === FREE_STREAM.alpn) &&
        freeExecution
      ) {
        await handleFreeExecutionConnection(
          connection,
          freeExecution,
          controller.signal,
          () =>
            routeAllowed(connection)
              ? (limiter.enter(peer) ?? void connection.close(...refusal()))
              : undefined,
          () => closed,
          () => routeAllowed(connection),
          alpn === FREE_STREAM.alpn,
        );
        return;
      }
      if (paid) {
        const stopEnds = () => {
          if (!answering(peer)) held.replace(slotOf(peer, SESSION_STOP.alpn));
        };
        const slot = slotOf(peer, alpn);
        const mine = held.hold(slot, connection, leave, stopEnds, first);
        await servePaid(
          alpn,
          connection,
          batchSessions,
          controller,
          mine,
        ).finally(mine.end);
        return;
      }
      if (alpn !== GYBLOS_ALPN) {
        connection.close(streamCloseCode, []);
        return;
      }
      await handleIrohConnection(
        connection,
        (stream) => respond(stream, connection, controller.signal),
        () => closed,
      );
    } finally {
      controller.abort();
      leave();
    }
  }

  async function accept(endpoint: SellerEndpoint) {
    while (!closed) {
      const incoming = await endpoint.acceptNext();
      if (!incoming) break;
      try {
        const source = connectionSource(await incoming.remoteAddr());
        const allowed = admission.attempt(source ?? 'unknown');
        if (!source || !allowed) {
          await incoming.refuse();
          continue;
        }
        if (!(await incoming.remoteAddrValidated())) {
          await incoming.retry();
          continue;
        }
        const releasePending = admission.pending(source);
        if (!releasePending) {
          await incoming.refuse();
          continue;
        }
        void (async () => {
          let expired = false;
          const native = (async () => (await incoming.accept()).connect())();
          let connection: Connection;
          try {
            connection = await withDeadline(native, connectMs, () => {
              expired = true;
            });
          } catch {
            // Reserve uncancellable native work until it actually settles.
            if (expired)
              await native.then(
                (late) => late.close(streamCloseCode, []),
                () => undefined,
              );
            return;
          } finally {
            releasePending();
          }
          if (closed) {
            connection.close(streamCloseCode, []);
            return;
          }
          const close = () => connection.close(streamCloseCode, []);
          void handle(connection).catch(close);
        })().catch(() => undefined);
      } catch {
        await incoming.ignore().catch(() => undefined);
      }
    }
  }
  return servePeerListeners(
    listeners,
    accept,
    () => {
      closed = true;
      places.closeAll();
    },
    onListenerEnd,
  );
}
