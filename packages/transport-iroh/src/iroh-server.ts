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
import type * as Peer from '@gyblos/protocol/peer';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';
import { SESSION_STOP } from '@gyblos/protocol/session-stop';
import { SESSION_TOP_UP } from '@gyblos/protocol/session-top-up';

import {
  connectionFamily,
  connectionSource,
  createConnectionAdmission,
  isPaidAlpn,
} from './admission';
import { admitBatchQuery } from './batch-admission';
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
import { createPeerConnections, slotOf } from './peer-connections';
import { createReceiptServer } from './receipt-server';
import type { ReceiptService } from './receipt-service';
import { decodeRequest, encodeResponse } from './wire';

const { streamCloseCode } = HTTP_OVER_IROH;
const { connectMs, requestMs } = TRANSPORT_TIMEOUTS;
const REQUEST_BYTES = HTTP_OVER_IROH.bodyBytes + HTTP_OVER_IROH.headerBytes;

export function serveIroh(
  listeners: Peer.SellerEndpoint | readonly Peer.SellerEndpoint[],
  origin: string,
  relayOnly = false,
  control?: ControlService,
  freeExecution?: FreeExecutionService,
  limits: TransportLimits = TRANSPORT_LIMITS,
  receipts?: ReceiptService,
  batchSessions?: BatchChannelService,
) {
  const receiptServer = receipts ? createReceiptServer(receipts) : undefined;
  const limiter = createPeerLimiter(Date.now, limits);
  const admission = createConnectionAdmission(undefined, limits);
  const sessionQueries = new ControlAdmission(() => performance.now());
  const connections = new Set<Peer.SellerConnection>();
  const streamPeers = new Set<string>();
  const held = createPeerConnections();
  let streamsActive = 0;
  let closed = false;

  // Relay-only refuses every path except the relay and a same-machine loopback path.
  const routeAllowed = (connection: Peer.SellerConnection) =>
    !relayOnly || relayOnlyAllows(connection);

  async function respond(
    stream: Peer.PeerStream,
    connection: Peer.SellerConnection,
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
    connection: Peer.SellerConnection,
    signal: AbortSignal,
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

  async function batchConnection(
    connection: Peer.SellerConnection,
    signal: AbortSignal,
    peer: string,
    mine: ReturnType<typeof held.hold>,
  ) {
    if (!batchSessions) return;
    const blocks =
      Buffer.from(connection.alpn()).toString() === SESSION_BLOCKS.alpn;
    await handleBatchChannelConnection(
      connection,
      mine.watch(batchSessions),
      signal,
      async (querySignal) => {
        if (!routeAllowed(connection)) return undefined;
        const served = mine.serve();
        const lease = await limiter.waitQuery(peer, querySignal);
        const release = () => {
          served();
          lease?.();
        };
        if (!lease || querySignal.aborted || !routeAllowed(connection)) {
          release();
          return undefined;
        }
        try {
          // Keep the endpoint lease and original ingress deadline while the query bucket refills.
          await admitBatchQuery(sessionQueries, peer, querySignal);
          return release;
        } catch {
          release();
          return undefined;
        }
      },
      () => closed,
      () => routeAllowed(connection),
      {
        admit: () => limiter.consume(peer),
        delivered: () => limiter.delivered(peer),
      },
      blocks,
    );
  }

  async function servePaid(
    alpn: string,
    connection: Peer.SellerConnection,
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
    if (alpn !== SESSION_STOP.alpn)
      return batchConnection(connection, signal, peer, mine);
    const stops = held.stopping(service);
    return handleStopConnection(connection, stops, signal, isClosed, allowed);
  }

  function leasesFor(peer: string, alpn: string, paid: boolean) {
    const family = connectionFamily(alpn);
    const releasePeer = admission.established(
      peer,
      family,
      paid ? () => held.replace(slotOf(peer, alpn)) : undefined,
    );
    if (!releasePeer) return undefined;
    const releaseQuota = paid
      ? limiter.registerQuery(peer, family)
      : limiter.register(peer, family);
    if (releaseQuota) return [releaseQuota, releasePeer];
    releasePeer();
    return undefined;
  }

  async function handle(connection: Peer.SellerConnection) {
    const peer = connection.remoteId().toString();
    const alpn = Buffer.from(connection.alpn()).toString();
    const paid = isPaidAlpn(alpn) && batchSessions !== undefined;
    const refusal = () => refusalClose(alpn, limiter.limitedMs(peer));
    const leases = leasesFor(peer, alpn, paid);
    if (!leases) return connection.close(...refusal());
    connections.add(connection);
    const controller = new AbortController();
    void connection.closed().then(
      () => controller.abort(),
      () => controller.abort(),
    );
    try {
      if (alpn === RECEIPT_CHANNEL.alpn && receiptServer) {
        await receiptConnection(connection, controller.signal);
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
        const mine = held.hold(slotOf(peer, alpn), connection, leases);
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
      connections.delete(connection);
      for (const release of leases) release();
    }
  }

  async function accept(endpoint: Peer.SellerEndpoint) {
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
          let connection: Peer.SellerConnection;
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
          void handle(connection).catch(() =>
            connection.close(streamCloseCode, []),
          );
        })().catch(() => undefined);
      } catch {
        await incoming.ignore().catch(() => undefined);
      }
    }
  }
  const endpoints = 'acceptNext' in listeners ? [listeners] : listeners;
  const running = Promise.all(endpoints.map(accept)).then(() => undefined);
  const stop = async () => {
    if (closed) return;
    closed = true;
    for (const connection of connections) connection.close(streamCloseCode, []);
    await Promise.all(endpoints.map((endpoint) => endpoint.close()));
  };
  void running.catch(() => {
    void stop().catch(() => {});
  });
  return {
    running,
    async close() {
      await stop();
      await running;
    },
  };
}
