import {
  connect,
  constants,
  sensitiveHeaders,
  type ClientHttp2Session,
  type ClientHttp2Stream,
  type IncomingHttpHeaders,
  type SecureClientSessionOptions,
} from 'node:http2';

import {
  HTTPS_PEER,
  HTTPS_PEER_ROLES,
  parseHttpsOrigin,
  verifyHttpsPeerProof,
} from '@gyblos/protocol/https-peer';
import type {
  BuyerConnection,
  BuyerEndpoint,
  PeerAddress,
} from '@gyblos/protocol/peer';

import { HTTPS_FAILURES, HTTPS_TRANSPORT, HttpsPeerError } from './constants';
import { publicHttpsLookup } from './lookup';
import {
  peerConnection,
  signPeer,
  tlsBinding,
  trackSession,
  type PeerIdentity,
} from './peer';
import { httpsStream } from './stream';

type Dial = (
  origin: string,
  options: SecureClientSessionOptions,
) => ClientHttp2Session;

function response(stream: ClientHttp2Stream) {
  return new Promise<IncomingHttpHeaders>((resolve, reject) => {
    const fail = () => reject(new HttpsPeerError(HTTPS_FAILURES.FRAME));
    stream.once('close', fail);
    stream.on('error', fail);
    stream.once('response', (headers) => {
      if (headers[':status'] !== constants.HTTP_STATUS_OK) fail();
      else resolve(headers);
    });
  });
}

function headers(origin: string, path: string) {
  return {
    ':method': HTTPS_PEER.method,
    ':scheme': HTTPS_PEER.scheme,
    ':authority': new URL(origin).host,
    ':path': path,
  };
}

async function authenticate(
  session: ClientHttp2Session,
  buyer: PeerIdentity,
  sellerNodeId: string,
  origin: string,
  alpn: string,
): Promise<BuyerConnection> {
  const binding = {
    origin,
    buyerNodeId: buyer.nodeId,
    sellerNodeId,
    alpn,
    binding: tlsBinding(session, true),
  };
  const proof = await signPeer(HTTPS_PEER_ROLES.BUYER, binding, buyer.signer);
  const request = session.request(
    {
      ...headers(origin, HTTPS_PEER.connectPath),
      [HTTPS_PEER.buyerHeader]: buyer.nodeId,
      [HTTPS_PEER.alpnHeader]: alpn,
      [HTTPS_PEER.proofHeader]: proof,
      [sensitiveHeaders]: [HTTPS_PEER.proofHeader, HTTPS_PEER.buyerHeader],
    },
    { endStream: true },
  );
  const received = response(request);
  request.resume();
  const signature = (await received)[HTTPS_PEER.proofHeader];
  if (
    !(await verifyHttpsPeerProof(HTTPS_PEER_ROLES.SELLER, binding, signature))
  )
    throw new HttpsPeerError(HTTPS_FAILURES.PEER);
  return {
    ...peerConnection(session, sellerNodeId, alpn),
    async openBi() {
      const stream = session.request(headers(origin, HTTPS_PEER.streamPath), {
        endStream: false,
      });
      try {
        const exchange = httpsStream(stream);
        await response(stream);
        return exchange;
      } catch {
        session.destroy();
        throw new HttpsPeerError(HTTPS_FAILURES.FRAME);
      }
    },
  };
}

function establish(
  session: ClientHttp2Session,
  identity: PeerIdentity,
  target: PeerAddress,
  origin: string,
  alpn: string,
) {
  return new Promise<BuyerConnection>((resolve, reject) => {
    const closed = () => reject(new HttpsPeerError(HTTPS_FAILURES.CONNECT));
    session.once('close', closed);
    session.on('stream', () => session.destroy());
    session.once('connect', () => {
      void authenticate(
        session,
        identity,
        target.id().toString(),
        origin,
        alpn,
      ).then(resolve, reject);
    });
  });
}

export function createHttpsBuyer(
  identity: PeerIdentity,
  dial: Dial = connect,
): BuyerEndpoint {
  const sessions = new Set<ClientHttp2Session>();
  let closed = false;
  return {
    id: () => identity.nodeId,
    boundSockets: () => [],
    async connect(target, protocol) {
      if (closed) throw new HttpsPeerError(HTTPS_FAILURES.CLOSED);
      const origin = parseHttpsOrigin(target.httpsOrigin);
      if (target.relayUrl() || target.directAddresses().length)
        throw new HttpsPeerError(HTTPS_FAILURES.PEER);
      const session = dial(origin, {
        minVersion: HTTPS_TRANSPORT.tls,
        rejectUnauthorized: true,
        servername: new URL(origin).hostname,
        lookup: publicHttpsLookup,
        maxHeaderListPairs: HTTPS_TRANSPORT.maxHeaders,
        settings: {
          enablePush: false,
          maxHeaderListSize: HTTPS_TRANSPORT.maxHeaderBytes,
        },
      });
      sessions.add(session);
      const ready = trackSession(session, () => sessions.delete(session));
      try {
        const link = await establish(
          session,
          identity,
          target,
          origin,
          Buffer.from(protocol).toString(),
        );
        if (session.destroyed || closed)
          throw new HttpsPeerError(HTTPS_FAILURES.CLOSED);
        ready();
        return link;
      } catch (error) {
        session.destroy();
        if (error instanceof HttpsPeerError) throw error;
        throw new HttpsPeerError(HTTPS_FAILURES.CONNECT);
      }
    },
    async close() {
      closed = true;
      for (const session of sessions) session.destroy();
    },
  };
}
