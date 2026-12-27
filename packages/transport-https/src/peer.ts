import type { Http2Session } from 'node:http2';
import { isIPv6 } from 'node:net';
import { TLSSocket } from 'node:tls';

import { TRANSPORT_TIMEOUTS } from '@gyblos/config';
import {
  HTTPS_PEER,
  httpsPeerProofBytes,
  parseHttpsOrigin,
  type HttpsPeerBinding,
  type HttpsPeerRole,
} from '@gyblos/protocol/https-peer';
import type { PeerAddress, PeerConnection } from '@gyblos/protocol/peer';
import type { Signer } from '@gyblos/protocol/signing';

import { HTTPS_FAILURES, HTTPS_TRANSPORT, HttpsPeerError } from './constants';

export interface PeerIdentity {
  nodeId: string;
  signer: Signer;
}

export function httpsDestination(nodeId: string, origin: string): PeerAddress {
  return {
    id: () => nodeId,
    httpsOrigin: parseHttpsOrigin(origin),
    relayUrl: () => null,
    directAddresses: () => [],
  };
}

export function socketAddress(host: string, port: number) {
  return (isIPv6(host) ? '[' + host + ']' : host) + ':' + port;
}

export function tlsBinding(session: Http2Session, buyer: boolean) {
  const socket = session.socket;
  if (
    !(socket instanceof TLSSocket) ||
    socket.getProtocol() !== HTTPS_TRANSPORT.tls ||
    socket.alpnProtocol !== HTTPS_TRANSPORT.alpn ||
    (buyer && !socket.authorized)
  )
    throw new HttpsPeerError(HTTPS_FAILURES.PEER);
  return socket
    .exportKeyingMaterial(
      HTTPS_PEER.exporterLength,
      HTTPS_PEER.exporterLabel,
      Buffer.alloc(0),
    )
    .toString('hex');
}

export async function signPeer(
  role: HttpsPeerRole,
  binding: HttpsPeerBinding,
  signer: Signer,
) {
  return Buffer.from(await signer(httpsPeerProofBytes(role, binding))).toString(
    'hex',
  );
}

export function trackSession(session: Http2Session, closed: () => void) {
  const timeout = setTimeout(
    () => session.destroy(),
    TRANSPORT_TIMEOUTS.connectMs,
  );
  timeout.unref();
  const ready = () => clearTimeout(timeout);
  session.on('error', () => session.destroy());
  session.once('close', () => {
    ready();
    closed();
  });
  session.on('goaway', () => session.destroy());
  return ready;
}

export function peerConnection(
  session: Http2Session,
  nodeId: string,
  alpn: string,
): PeerConnection {
  const closed = new Promise<string>((resolve) => {
    session.once('close', () => resolve(HTTPS_TRANSPORT.closed));
  });
  return {
    alpn: () => [...Buffer.from(alpn)],
    remoteId: () => nodeId,
    paths: () =>
      session.destroyed
        ? []
        : [
            {
              isSelected: true,
              isIp: true,
              isRelay: false,
              remoteAddr: session.socket.remoteAddress ?? '',
            },
          ],
    closed: () => closed,
    closeReason: () =>
      session.destroyed || session.closed ? HTTPS_TRANSPORT.closed : null,
    close: () => session.destroy(),
  };
}
