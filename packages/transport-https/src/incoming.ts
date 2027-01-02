import {
  constants,
  sensitiveHeaders,
  type IncomingHttpHeaders,
  type ServerHttp2Session,
  type ServerHttp2Stream,
} from 'node:http2';

import {
  HTTPS_PEER,
  HTTPS_PEER_ROLES,
  verifyHttpsPeerProof,
} from '@gyblos/protocol/https-peer';
import type {
  PeerIncoming,
  PeerStream,
  SellerConnection,
} from '@gyblos/protocol/peer';

import { HTTPS_FAILURES, HTTPS_TRANSPORT, HttpsPeerError } from './constants';
import { Inbox } from './inbox';
import {
  peerConnection,
  signPeer,
  socketAddress,
  tlsBinding,
  trackSession,
} from './peer';
import type { HttpsSellerOptions } from './seller';
import { httpsStream } from './stream';

interface Handshake {
  stream: ServerHttp2Stream;
  headers: IncomingHttpHeaders;
}

function service(headers: IncomingHttpHeaders, seller: HttpsSellerOptions) {
  const buyerNodeId = headers[HTTPS_PEER.buyerHeader];
  const alpn = headers[HTTPS_PEER.alpnHeader];
  if (
    typeof buyerNodeId !== 'string' ||
    typeof alpn !== 'string' ||
    !seller.alpns.includes(alpn)
  )
    throw new HttpsPeerError(HTTPS_FAILURES.PEER);
  return { buyerNodeId, alpn };
}

async function authenticate(
  session: ServerHttp2Session,
  seller: HttpsSellerOptions,
  { stream, headers }: Handshake,
) {
  const { buyerNodeId, alpn } = service(headers, seller);
  const binding = {
    origin: seller.origin,
    buyerNodeId,
    sellerNodeId: seller.nodeId,
    alpn,
    binding: tlsBinding(session, false),
  };
  if (
    !(await verifyHttpsPeerProof(
      HTTPS_PEER_ROLES.BUYER,
      binding,
      headers[HTTPS_PEER.proofHeader],
    ))
  )
    throw new HttpsPeerError(HTTPS_FAILURES.PEER);
  const signature = await signPeer(
    HTTPS_PEER_ROLES.SELLER,
    binding,
    seller.signer,
  );
  if (session.destroyed || stream.destroyed || stream.aborted)
    throw new HttpsPeerError(HTTPS_FAILURES.CLOSED);
  stream.respond(
    {
      ':status': constants.HTTP_STATUS_OK,
      [HTTPS_PEER.proofHeader]: signature,
      [sensitiveHeaders]: [HTTPS_PEER.proofHeader],
    },
    { endStream: true },
  );
  return peerConnection(session, buyerNodeId, alpn);
}

function sellerConnection(
  peer: ReturnType<typeof peerConnection>,
  session: ServerHttp2Session,
  data: Inbox<PeerStream>,
): SellerConnection {
  return {
    ...peer,
    async acceptBi() {
      const stream = await data.next();
      if (!stream) throw new HttpsPeerError(HTTPS_FAILURES.CLOSED);
      return stream;
    },
    setReceiveWindow(count) {
      session.setLocalWindowSize(
        Math.min(Number(count), HTTPS_TRANSPORT.maxWindow),
      );
    },
    setMaxConcurrentBiStreams(count) {
      const maxConcurrentStreams = Number(count);
      if (maxConcurrentStreams !== session.localSettings.maxConcurrentStreams)
        session.settings({ maxConcurrentStreams });
      data.limit = maxConcurrentStreams;
    },
    setMaxConcurrentUniStreams(count) {
      if (count !== 0n) throw new HttpsPeerError(HTTPS_FAILURES.FRAME);
    },
  };
}

function routeMatches(headers: IncomingHttpHeaders, host: string) {
  return (
    headers[':method'] === HTTPS_PEER.method &&
    headers[':scheme'] === HTTPS_PEER.scheme &&
    headers[':authority'] === host
  );
}

function receive(
  session: ServerHttp2Session,
  options: HttpsSellerOptions,
  hello: Inbox<Handshake>,
  streams: Inbox<PeerStream>,
  ready: () => boolean,
) {
  const host = new URL(options.origin).host;
  let first = true;
  session.on('stream', (stream, headers, flags) => {
    stream.on('error', () => {});
    try {
      if (!routeMatches(headers, host)) return session.destroy();
      if (first) {
        first = false;
        if (
          headers[':path'] !== HTTPS_PEER.connectPath ||
          !(flags & constants.NGHTTP2_FLAG_END_STREAM) ||
          !hello.push({ stream, headers })
        )
          return session.destroy();
        stream.resume();
        return;
      }
      if (
        !ready() ||
        headers[':path'] !== HTTPS_PEER.streamPath ||
        headers[HTTPS_PEER.buyerHeader] !== undefined ||
        headers[HTTPS_PEER.alpnHeader] !== undefined ||
        headers[HTTPS_PEER.proofHeader] !== undefined
      )
        return session.destroy();
      const exchange = httpsStream(stream);
      if (!streams.push(exchange)) return session.destroy();
      stream.respond({ ':status': constants.HTTP_STATUS_OK });
    } catch {
      session.destroy();
    }
  });
}

export function offerPeer(
  session: ServerHttp2Session,
  options: HttpsSellerOptions,
  pending: Inbox<PeerIncoming>,
  onClose: () => void,
) {
  const hello = new Inbox<Handshake>(HTTPS_TRANSPORT.handshakeStreams);
  const streams = new Inbox<PeerStream>(options.limits.maxPeerConcurrent);
  const refuse = async () => session.destroy();
  const address = socketAddress(
    session.socket.remoteAddress ?? '',
    session.socket.remotePort ?? 0,
  );
  let authenticated = false;
  let accepted = false;
  const ready = trackSession(session, () => {
    hello.close();
    streams.close();
    pending.drop(incoming);
    onClose();
  });
  const connect = async () => {
    try {
      if (accepted) throw new HttpsPeerError(HTTPS_FAILURES.PEER);
      accepted = true;
      const request = await hello.next();
      if (!request) throw new HttpsPeerError(HTTPS_FAILURES.PEER);
      const peer = await authenticate(session, options, request);
      authenticated = true;
      ready();
      return sellerConnection(peer, session, streams);
    } catch {
      session.destroy();
      throw new HttpsPeerError(HTTPS_FAILURES.PEER);
    }
  };
  const incoming: PeerIncoming = {
    remoteAddr: async () => ({ kind: HTTPS_TRANSPORT.source, addr: address }),
    remoteAddrValidated: async () => !session.destroyed,
    accept: async () => ({ connect }),
    refuse,
    retry: refuse,
    ignore: refuse,
  };
  receive(session, options, hello, streams, () => authenticated);
  if (!pending.push(incoming)) session.destroy();
}
