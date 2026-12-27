import { PeerConnectionError } from '@gyblos/protocol/peer';

export const HTTPS_TRANSPORT = {
  tls: 'TLSv1.3',
  alpn: 'h2',
  maxHeaders: 16,
  maxHeaderBytes: 4096,
  handshakeStreams: 1,
  maxWindow: 2_147_483_647,
  source: 'ip',
  closed: 'HTTPS peer closed',
} as const;

export const HTTPS_FAILURES = {
  BIND: 'HTTPS_LISTEN_FAILED',
  PEER: 'HTTPS_INVALID_PEER',
  CONNECT: 'HTTPS_CONNECT_FAILED',
  CLOSED: 'HTTPS_PEER_CLOSED',
  FRAME: 'HTTPS_STREAM_REFUSED',
  LIMIT: 'HTTPS_CAPACITY_EXCEEDED',
} as const;

type HttpsFailure = (typeof HTTPS_FAILURES)[keyof typeof HTTPS_FAILURES];

export class HttpsPeerError extends PeerConnectionError {
  readonly retryable: boolean;
  constructor(readonly code: HttpsFailure) {
    super(code);
    this.retryable = code === HTTPS_FAILURES.CONNECT;
    this.name = 'HttpsPeerError';
  }
}
