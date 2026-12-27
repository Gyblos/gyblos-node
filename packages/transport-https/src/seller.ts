import { X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { createSecureServer, type ServerHttp2Session } from 'node:http2';
import type { Socket } from 'node:net';

import { TRANSPORT_TIMEOUTS, type TransportLimits } from '@gyblos/config';
import { parseHttpsOrigin } from '@gyblos/protocol/https-peer';
import type { PeerIncoming, SellerEndpoint } from '@gyblos/protocol/peer';

import { HTTPS_FAILURES, HTTPS_TRANSPORT, HttpsPeerError } from './constants';
import { Inbox } from './inbox';
import { offerPeer } from './incoming';
import { httpsDestination, socketAddress, type PeerIdentity } from './peer';

export interface HttpsSellerOptions extends PeerIdentity {
  origin: string;
  cert: Buffer;
  key: Buffer;
  host: string;
  port: number;
  alpns: readonly string[];
  limits: TransportLimits;
}

function listener(options: HttpsSellerOptions) {
  const { cert, key, origin } = options;
  const hostname = new URL(parseHttpsOrigin(origin)).hostname;
  if (!new X509Certificate(cert).checkHost(hostname))
    throw new HttpsPeerError(HTTPS_FAILURES.BIND);
  return createSecureServer({
    cert,
    key,
    allowHTTP1: false,
    minVersion: HTTPS_TRANSPORT.tls,
    handshakeTimeout: TRANSPORT_TIMEOUTS.connectMs,
    maxHeaderListPairs: HTTPS_TRANSPORT.maxHeaders,
    settings: {
      maxConcurrentStreams: HTTPS_TRANSPORT.handshakeStreams,
      maxHeaderListSize: HTTPS_TRANSPORT.maxHeaderBytes,
    },
  });
}

async function listen(options: HttpsSellerOptions): Promise<SellerEndpoint> {
  const server = listener(options);
  const pending = new Inbox<PeerIncoming>();
  const sessions = new Set<ServerHttp2Session>();
  const sockets = new Set<Socket>();
  server.maxConnections =
    options.limits.maxConnections + options.limits.maxPendingConnections;
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('session', (session) => {
    sessions.add(session);
    offerPeer(session, options, pending, () => sessions.delete(session));
  });
  let stopping: Promise<void> | undefined;
  const close = () => {
    pending.close();
    for (const session of sessions) session.destroy();
    for (const socket of sockets) socket.destroy();
    return (stopping ??= new Promise<void>((resolve) =>
      server.close(() => resolve()),
    ));
  };
  server.listen(options.port, options.host);
  await once(server, 'listening');
  server.on('error', () => void close());
  const address = server.address();
  if (!address || typeof address === 'string') {
    await close();
    throw new HttpsPeerError(HTTPS_FAILURES.BIND);
  }
  return {
    id: () => options.nodeId,
    addr: () => httpsDestination(options.nodeId, options.origin),
    boundSockets: () => [socketAddress(address.address, address.port)],
    async online() {
      if (!server.listening) throw new HttpsPeerError(HTTPS_FAILURES.CLOSED);
    },
    acceptNext: () => pending.next(),
    close,
  };
}

export async function bindHttpsSeller(options: HttpsSellerOptions) {
  try {
    return await listen(options);
  } catch {
    throw new HttpsPeerError(HTTPS_FAILURES.BIND);
  }
}
