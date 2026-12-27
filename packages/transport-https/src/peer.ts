import { constants, type Http2Session } from 'node:http2';
import { isIPv6 } from 'node:net';
import { TLSSocket } from 'node:tls';

import { TRANSPORT_TIMEOUTS } from '@gyblos/config';
import { CONTROL_REFUSAL } from '@gyblos/protocol/constants';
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

const refusalPattern = new RegExp(
  `^${CONTROL_REFUSAL.limit} \\d{1,${CONTROL_REFUSAL.maxDigits}}$`,
);
function refusal(bytes?: Buffer) {
  if (
    !bytes ||
    bytes.length > CONTROL_REFUSAL.limit.length + 1 + CONTROL_REFUSAL.maxDigits
  )
    return undefined;
  const reason = bytes.toString();
  return reason === CONTROL_REFUSAL.busy || refusalPattern.test(reason)
    ? reason
    : undefined;
}

function closePeer(session: Http2Session, code: bigint, bytes: number[]) {
  if (session.destroyed || session.closed) return;
  if (code !== CONTROL_REFUSAL.closeCode) return session.destroy();
  const payload = Buffer.from(bytes);
  if (!refusal(payload)) return session.destroy();
  try {
    session.goaway(constants.NGHTTP2_NO_ERROR, 0, payload);
    session.close();
    const timer = setTimeout(
      () => session.destroy(),
      TRANSPORT_TIMEOUTS.connectMs,
    );
    timer.unref();
    session.once('close', () => clearTimeout(timer));
  } catch {
    session.destroy();
  }
}

export function peerConnection(
  session: Http2Session,
  nodeId: string,
  alpn: string,
): PeerConnection {
  let reason: string = HTTPS_TRANSPORT.closed;
  session.prependOnceListener(
    'goaway',
    (code: number, _id: number, data?: Buffer) => {
      if (code === constants.NGHTTP2_NO_ERROR) reason = refusal(data) ?? reason;
    },
  );
  const closed = new Promise<string>((resolve) => {
    session.once('close', () => resolve(reason));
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
              isHttps: true,
              remoteAddr: session.socket.remoteAddress ?? '',
            },
          ],
    closed: () => closed,
    closeReason: () => (session.destroyed || session.closed ? reason : null),
    close: (code, bytes) => closePeer(session, code, bytes),
  };
}
